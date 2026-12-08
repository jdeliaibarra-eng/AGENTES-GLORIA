-- AGENTE DE ALMACÉN (WMS): recibir → ubicar → preparar → confirmar, con la orden de preparación que llega del ERP
-- y la carga autorizada que sale hacia Transporte. Teoría: GE703 S11 (WMS: recibir, ubicar, preparar y confirmar;
-- «el WMS devuelve al ERP la cantidad efectivamente preparada»; el ID de pedido vincula los eventos entre sistemas).
-- Ejecutar DESPUÉS de 01 a 05. Solo crea funciones en public: no toca tablas existentes ni simulaciones abiertas.
-- Es seguro volver a ejecutarlo. Datos sintéticos.
-- Cada simulación crea estas tablas en SU esquema demo_<uuid> la primera vez que usa el almacén (idempotente),
-- por eso funciona también con las simulaciones que ya estaban abiertas. Nunca se reinicia lo ya registrado.

-- La bitácora de integración solo admite altas: nadie puede reescribir lo que pasó (S11: bitácora y trazabilidad).
CREATE OR REPLACE FUNCTION public.almacen_solo_altas() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'La bitácora del almacén es de solo lectura: no se pueden modificar ni borrar eventos.';
END $f$;

CREATE OR REPLACE FUNCTION public.demo_almacen_configurar(p_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  v_sc text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('almacen-wms-' || p_id::text, 0));
  SELECT esquema INTO v_sc FROM public.demo_sesiones WHERE id_sesion=p_id;
  IF v_sc IS NULL OR v_sc <> 'demo_' || replace(p_id::text,'-','') THEN
    RAISE EXCEPTION 'La sesión de demostración no está inicializada';
  END IF;
  -- Marcador de instalación completa: la última tabla creada. Si ya existe, no se reinicia nada de esta sesión.
  IF to_regclass(format('%I.eventos_wms',v_sc)) IS NOT NULL THEN
    RETURN;
  END IF;

  -- Ubicaciones del almacén (maestro). El almacén de la tabla de lotes es ALM-ATE (seco) o ALM-FRIO (cadena de frío).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.ubicaciones (
    id_ubicacion text PRIMARY KEY, almacen text NOT NULL, capacidad_cajas integer NOT NULL CHECK (capacidad_cajas>0))$q$,v_sc);
  EXECUTE format($q$INSERT INTO %I.ubicaciones(id_ubicacion,almacen,capacidad_cajas) VALUES
    ('A-01','ALM-ATE',600),('A-02','ALM-ATE',600),('A-03','ALM-ATE',600),('A-04','ALM-ATE',600),
    ('F-01','ALM-FRIO',300),('F-02','ALM-FRIO',300) ON CONFLICT DO NOTHING$q$,v_sc);

  -- Ubicar: cada lote queda asociado a UNA ubicación (S11, lámina «Ubicar»).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.ubicaciones_lote (
    id_lote text PRIMARY KEY, id_ubicacion text NOT NULL, ubicado_por text NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  -- Existencias que ya estaban en el almacén: se cargan ubicadas. Un lote en inspección NO se ubica hasta que Calidad decida.
  EXECUTE format($q$INSERT INTO %1$I.ubicaciones_lote(id_lote,id_ubicacion,ubicado_por)
    SELECT l.id_lote,
           CASE l.id_lote WHEN 'LOT-UHT-01' THEN 'A-01' WHEN 'LOT-EVA-01' THEN 'A-03' WHEN 'LOT-FRE-01' THEN 'F-01'
                ELSE CASE WHEN l.almacen='ALM-FRIO' THEN 'F-02' ELSE 'A-02' END END,
           'Carga inicial'
      FROM %1$I.stock_lotes l WHERE l.calidad='LIBERADO' ON CONFLICT DO NOTHING$q$,v_sc);

  -- Recibir: producción entregada al almacén (cajas y estado). Se vincula con la asignación del pedido.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.recepciones_wms (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_asignacion bigint NOT NULL UNIQUE,
    id_plan text NOT NULL, id_lote text NOT NULL, id_producto text NOT NULL, cajas integer NOT NULL CHECK (cajas>0),
    fecha_vencimiento date NOT NULL, estado_calidad text NOT NULL, registrada_por text NOT NULL,
    fecha date NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Orden de preparación (ERP → WMS): qué recoger, cuánto y de qué ubicación. «tareas» = filas de picking por lote.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.ordenes_preparacion (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_pedido uuid NOT NULL,
    version integer NOT NULL, clave text NOT NULL UNIQUE, estado text NOT NULL,
    lineas jsonb NOT NULL, tareas jsonb NOT NULL, destino jsonb, fecha_prometida date,
    fecha date NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE (id_pedido,version))$q$,v_sc);

  -- Confirmar: cantidad efectivamente preparada y excepción (S11, lámina «Confirmar»). Una confirmación por orden.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.confirmaciones_preparacion (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_orden uuid NOT NULL UNIQUE, id_pedido uuid NOT NULL,
    lineas jsonb NOT NULL, registrada_por text NOT NULL, fecha date NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Alerta de faltante: evento, evidencia, prioridad, plazo y responsable (S11, «Alertas, agentes y límites»).
  -- La decisión (despacho parcial o nueva fecha) es de Jefatura Comercial y del cliente, no del agente.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.faltantes_preparacion (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_orden uuid NOT NULL UNIQUE, id_pedido uuid NOT NULL,
    lineas jsonb NOT NULL, recomendacion text NOT NULL, prioridad text NOT NULL, plazo date NOT NULL,
    responsable text NOT NULL, estado text NOT NULL, opcion text, nueva_fecha date, comentario text,
    decidido_por text, creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), decidido_en timestamptz, resuelto_en timestamptz)$q$,v_sc);

  -- Carga autorizada (WMS → TMS): lo único que Transporte puede mover. Detalle por lote y ubicación.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.cargas_autorizadas (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_pedido uuid NOT NULL,
    id_orden uuid NOT NULL UNIQUE, lineas jsonb NOT NULL, estado text NOT NULL DEFAULT 'LISTA_PARA_DESPACHO',
    fecha date NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Bitácora de integración inmutable: identificador, origen, destino, tipo, versión, estado, correlación (= ID de pedido),
  -- resultado y fecha. La clave de idempotencia evita procesar dos veces el mismo evento (S11, «Intercambio e integración»).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.eventos_wms (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid, id_orden uuid, tipo text NOT NULL,
    origen text NOT NULL, destino text NOT NULL, version integer NOT NULL DEFAULT 1, estado text NOT NULL,
    resultado text NOT NULL, actor text NOT NULL, detalle jsonb, clave text UNIQUE,
    fecha_sim date NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  EXECUTE format($q$DROP TRIGGER IF EXISTS almacen_bitacora_inmutable ON %I.eventos_wms$q$,v_sc);
  EXECUTE format($q$CREATE TRIGGER almacen_bitacora_inmutable BEFORE UPDATE OR DELETE ON %I.eventos_wms
    FOR EACH ROW EXECUTE FUNCTION public.almacen_solo_altas()$q$,v_sc);
END $$;

SELECT 'Almacén (WMS) listo: las tablas se crean por simulación al abrir la vista de Almacén.' AS resultado;
