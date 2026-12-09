-- AGENTE DE TRANSPORTE (TMS): recibe la carga autorizada del WMS, planifica vehículo, secuencia y horario, confirma el despacho,
-- sigue los hitos del viaje y registra la constancia de entrega. Teoría: GE703 S11 (TMS: capacidad del vehículo, secuencia y
-- horarios de reparto, constancia de entrega; «el TMS recibe la carga autorizada y reporta los hitos del viaje»; una salida del
-- almacén y una entrega son eventos distintos; el ID de pedido vincula los eventos entre sistemas).
-- Ejecutar DESPUÉS de 01 a 06. Solo crea funciones en public: no toca tablas existentes ni simulaciones abiertas.
-- Es seguro volver a ejecutarlo. Datos sintéticos (la flota y los horarios son supuestos propios, no de las PPT).
-- Cada simulación crea estas tablas en SU esquema demo_<uuid> la primera vez que usa Transporte (idempotente).

-- La bitácora de integración solo admite altas (S11: bitácora y trazabilidad).
CREATE OR REPLACE FUNCTION public.transporte_solo_altas() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'La bitácora de transporte es de solo lectura: no se pueden modificar ni borrar eventos.';
END $f$;

CREATE OR REPLACE FUNCTION public.demo_transporte_configurar(p_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  v_sc text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('transporte-tms-' || p_id::text, 0));
  SELECT esquema INTO v_sc FROM public.demo_sesiones WHERE id_sesion=p_id;
  IF v_sc IS NULL OR v_sc <> 'demo_' || replace(p_id::text,'-','') THEN
    RAISE EXCEPTION 'La sesión de demostración no está inicializada';
  END IF;
  -- Reprogramaciones (excepción: cambio de la fecha de entrega). Va antes del marcador para que también la reciban las
  -- simulaciones que ya tenían Transporte. Versión del viaje y promesa original se conservan; la nueva fecha exige decisión de Jefatura.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.reprogramaciones (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_orden uuid NOT NULL,
    origen text NOT NULL CHECK (origen IN ('CLIENTE','GLORIA')), fecha_anterior date, nueva_fecha date NOT NULL, motivo text NOT NULL,
    estado text NOT NULL, comentario text, decidido_por text, creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), decidido_en timestamptz, aplicado_en timestamptz)$q$,v_sc);
  -- Incidentes en ruta (excepción: accidente, bloqueo o avería). El agente calcula el efecto; decide el jefe de transporte.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.incidentes_ruta (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_orden uuid NOT NULL,
    tipo text NOT NULL CHECK (tipo IN ('ACCIDENTE','BLOQUEO','AVERIA')), descripcion text NOT NULL, demora_min integer NOT NULL CHECK (demora_min>=0),
    inoperable boolean NOT NULL, hora text NOT NULL, eta_prevista text, estado text NOT NULL DEFAULT 'ABIERTO', opcion text, id_vehiculo_reemplazo text,
    eta_nueva text, comentario text, decidido_por text, creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), decidido_en timestamptz)$q$,v_sc);
  -- Guía de remisión: documento de transporte que se emite al confirmar el despacho. Guarda la cadena de identificadores
  -- (pedido, orden de preparación, carga, viaje) y el detalle por lote que viaja con la mercadería. El número es único.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.guias_remision (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_orden uuid NOT NULL, id_pedido uuid NOT NULL,
    id_carga uuid NOT NULL, numero_viaje text NOT NULL, numero_carga text, numero_orden_preparacion text, remitente text NOT NULL,
    destinatario jsonb NOT NULL, punto_partida text, vehiculo jsonb NOT NULL, conductor text NOT NULL, fecha_traslado date NOT NULL,
    hora_salida text NOT NULL, lineas jsonb NOT NULL, cajas integer NOT NULL, estado text NOT NULL DEFAULT 'EMITIDA',
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  -- La guía la emite el ALMACÉN antes de que salga la mercadería (GRE remitente). Puede anularse y volver a emitirse mientras el viaje no salga:
  -- por eso la unicidad por viaje solo rige para las guías no anuladas.
  EXECUTE format('ALTER TABLE %I.guias_remision DROP CONSTRAINT IF EXISTS guias_remision_id_orden_key',v_sc);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS guias_remision_vigente ON %I.guias_remision(id_orden) WHERE estado<>''ANULADA''',v_sc);
  -- Incidente: dónde estaba el vehículo y si la demora no se pudo estimar (no se inventa una hora de llegada).
  EXECUTE format('ALTER TABLE %I.incidentes_ruta ADD COLUMN IF NOT EXISTS sin_estimacion boolean NOT NULL DEFAULT false',v_sc);
  EXECUTE format('ALTER TABLE %I.incidentes_ruta ADD COLUMN IF NOT EXISTS ubicacion text',v_sc);
  EXECUTE format('ALTER TABLE %I.guias_remision ADD COLUMN IF NOT EXISTS tipo text NOT NULL DEFAULT ''GRE_REMITENTE''',v_sc);
  EXECUTE format('ALTER TABLE %I.guias_remision ADD COLUMN IF NOT EXISTS modalidad text NOT NULL DEFAULT ''TRANSPORTE_PRIVADO''',v_sc);
  EXECUTE format('ALTER TABLE %I.guias_remision ADD COLUMN IF NOT EXISTS motivo_traslado text NOT NULL DEFAULT ''VENTA''',v_sc);
  EXECUTE format('ALTER TABLE %I.guias_remision ADD COLUMN IF NOT EXISTS emitida_por text',v_sc);
  EXECUTE format('ALTER TABLE %I.guias_remision ADD COLUMN IF NOT EXISTS motivo_anulacion text',v_sc);
  -- Simulaciones que ya tenían la constancia: se le agrega la referencia a la guía (las nuevas la traen en su CREATE).
  IF to_regclass(format('%I.constancias_entrega',v_sc)) IS NOT NULL THEN
    EXECUTE format('ALTER TABLE %I.constancias_entrega ADD COLUMN IF NOT EXISTS numero_guia text',v_sc);
  END IF;
  -- Acuse del ERP: toda confirmación crítica enviada al ERP deja un acuse (recibido / no recibido / conciliado). Sin acuse, el ERP no avanza el
  -- estado del pedido y no se factura (S14: entrega no recibida por el ERP → conciliación).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.acuses_erp (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_orden uuid NOT NULL, tipo text NOT NULL, clave text NOT NULL UNIQUE,
    estado text NOT NULL, intentos integer NOT NULL DEFAULT 1, detalle jsonb, evidencia text, resuelto_por text,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), ultimo_intento timestamptz NOT NULL DEFAULT clock_timestamp(), resuelto_en timestamptz)$q$,v_sc);
  -- Interruptor de la simulación (p. ej. «el ERP no está disponible»): solo existe para poder probar la excepción.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.simulacion_tms (clave text PRIMARY KEY, valor text NOT NULL)$q$,v_sc);
  -- Viaje dividido: los viajes hijos apuntan al viaje original.
  IF to_regclass(format('%I.ordenes_transporte',v_sc)) IS NOT NULL THEN
    EXECUTE format('ALTER TABLE %I.ordenes_transporte ADD COLUMN IF NOT EXISTS id_viaje_origen uuid',v_sc);
  END IF;
  -- Marcador de instalación completa: la última tabla de la primera versión. Si ya existe, no se reinicia nada de esta sesión.
  IF to_regclass(format('%I.eventos_tms',v_sc)) IS NOT NULL THEN
    RETURN;
  END IF;

  -- Flota (maestro). El tipo debe coincidir con el requisito de la carga: la leche fresca viaja en frío.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.vehiculos (
    id_vehiculo text PRIMARY KEY, placa text NOT NULL, tipo text NOT NULL CHECK (tipo IN ('SECO','REFRIGERADO')),
    capacidad_cajas integer NOT NULL CHECK (capacidad_cajas>0), conductor text NOT NULL,
    estado text NOT NULL DEFAULT 'DISPONIBLE' CHECK (estado IN ('DISPONIBLE','MANTENIMIENTO','AVERIADO')))$q$,v_sc);
  EXECUTE format($q$INSERT INTO %I.vehiculos(id_vehiculo,placa,tipo,capacidad_cajas,conductor,estado) VALUES
    ('VEH-01','ABC-101','SECO',400,'Conductor A','DISPONIBLE'),
    ('VEH-02','ABC-102','SECO',150,'Conductor B','DISPONIBLE'),
    ('VEH-03','FRI-201','REFRIGERADO',300,'Conductor C','DISPONIBLE'),
    ('VEH-04','FRI-202','REFRIGERADO',80,'Conductor D','DISPONIBLE'),
    ('VEH-05','ABC-105','SECO',600,'Conductor E','MANTENIMIENTO')
    ON CONFLICT (id_vehiculo) DO NOTHING$q$,v_sc);

  -- Orden de transporte (viaje): una por carga autorizada y requisito (seco / refrigerado). La clave evita crearla dos veces.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.ordenes_transporte (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_pedido uuid NOT NULL, id_carga uuid NOT NULL,
    requisito text NOT NULL CHECK (requisito IN ('SECO','REFRIGERADO')), clave text NOT NULL UNIQUE, version integer NOT NULL DEFAULT 1,
    estado text NOT NULL, lineas jsonb NOT NULL, cajas integer NOT NULL, destino jsonb, id_viaje_origen uuid, fecha_prometida date, fecha_vigente date,
    id_vehiculo text, conductor text, ventana text, hora_salida text, hora_llegada_estimada text,
    fecha date NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), actualizado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Constancia de entrega: receptor, cantidad recibida, observación y resultado frente a la promesa (entrega completa y a tiempo).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.constancias_entrega (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_orden uuid NOT NULL UNIQUE, id_pedido uuid NOT NULL, receptor text NOT NULL,
    lineas jsonb NOT NULL, observacion text, hora text, numero_guia text, fecha date NOT NULL, completa boolean NOT NULL, a_tiempo boolean NOT NULL,
    cumple_promesa_vigente boolean NOT NULL, cumple_pedido_original boolean NOT NULL, registrada_por text NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Bitácora de integración inmutable: identificador, origen, destino, tipo, versión, estado, correlación (= ID de pedido), resultado y fecha.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.eventos_tms (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid, id_orden uuid, tipo text NOT NULL,
    origen text NOT NULL, destino text NOT NULL, version integer NOT NULL DEFAULT 1, estado text NOT NULL,
    resultado text NOT NULL, actor text NOT NULL, detalle jsonb, clave text UNIQUE, fecha_sim date NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  EXECUTE format('CREATE TRIGGER eventos_tms_solo_altas BEFORE UPDATE OR DELETE ON %I.eventos_tms FOR EACH ROW EXECUTE FUNCTION public.transporte_solo_altas()',v_sc);
END $$;
