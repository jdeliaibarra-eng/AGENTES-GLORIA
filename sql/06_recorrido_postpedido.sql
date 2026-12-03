-- RECORRIDO POSTERIOR AL PEDIDO (PC4): almacén → despacho → entrega → factura → cuenta por cobrar → conciliación → OTIF.
-- Ejecutar DESPUÉS de 01 a 05 (el botón «Iniciar caso PC4» usa los datos del caso de 05). Solo crea funciones en public: no toca
-- tablas existentes ni simulaciones abiertas. Es seguro volver a ejecutarlo. Datos sintéticos.
-- Cada simulación crea estas tablas en SU esquema demo_<uuid> la primera vez que usa el recorrido (idempotente),
-- por eso funciona también con las simulaciones que ya estaban abiertas. Nunca se reinicia lo ya registrado.

-- Evidencia inmutable: la promesa ORIGINAL de entrega no se puede modificar ni borrar (solo dejar de ser la vigente),
-- y la bitácora solo admite altas (nadie puede reescribir lo que pasó).
CREATE OR REPLACE FUNCTION public.pc4_proteger_promesa_original() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.tipo='ORIGINAL' THEN RAISE EXCEPTION 'La promesa original está congelada y no se puede borrar.'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.tipo='ORIGINAL' AND (NEW.lineas IS DISTINCT FROM OLD.lineas OR NEW.version IS DISTINCT FROM OLD.version
                              OR NEW.tipo IS DISTINCT FROM OLD.tipo OR NEW.id_pedido IS DISTINCT FROM OLD.id_pedido) THEN
    RAISE EXCEPTION 'La promesa original está congelada: no se puede modificar.';
  END IF;
  RETURN NEW;
END $f$;

CREATE OR REPLACE FUNCTION public.pc4_bitacora_solo_altas() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'La bitácora es de solo lectura: no se pueden modificar ni borrar eventos.';
END $f$;

CREATE OR REPLACE FUNCTION public.demo_pc4_configurar(p_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  v_sc text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('recorrido-pc4-' || p_id::text, 0));
  SELECT esquema INTO v_sc FROM public.demo_sesiones WHERE id_sesion=p_id;
  IF v_sc IS NULL OR v_sc <> 'demo_' || replace(p_id::text,'-','') THEN
    RAISE EXCEPTION 'La sesión de demostración no está inicializada';
  END IF;
  -- Si las tablas ya existen, jamás se reinician pedidos, guías, facturas ni bitácora de esta sesión.
  -- Marcador de instalación completa: la última tabla y la última columna agregadas. Si falta alguna, se completa (todo es idempotente).
  IF to_regclass(format('%I.liberaciones_calidad',v_sc)) IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=v_sc AND table_name='recepciones' AND column_name='constancia') THEN
    RETURN;
  END IF;

  -- Promesas de entrega: v1 = ORIGINAL (congelada); las renegociadas son versiones nuevas. "lineas" = [{id_producto,cajas,fecha}].
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.promesas_entrega (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    version integer NOT NULL, tipo text NOT NULL CHECK (tipo IN ('ORIGINAL','RENEGOCIADA')),
    lineas jsonb NOT NULL, vigente boolean NOT NULL DEFAULT true, motivo text,
    creado_en timestamptz NOT NULL DEFAULT now(), UNIQUE (id_pedido,version))$q$,v_sc);
  EXECUTE format($q$DROP TRIGGER IF EXISTS pc4_promesa_original ON %I.promesas_entrega$q$,v_sc);
  EXECUTE format($q$CREATE TRIGGER pc4_promesa_original BEFORE UPDATE OR DELETE ON %I.promesas_entrega
    FOR EACH ROW EXECUTE FUNCTION public.pc4_proteger_promesa_original()$q$,v_sc);

  -- Almacén: cantidad preparada por producto (total acumulado; manda el último registro).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.preparaciones (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    lineas jsonb NOT NULL, registrada_por text NOT NULL, creado_en timestamptz NOT NULL DEFAULT now())$q$,v_sc);

  -- Cambio de entrega: lo propone el agente, lo acepta el cliente y lo aprueba una persona (Jefatura Comercial).
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.solicitudes_cambio_entrega (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    propuesta jsonb NOT NULL, motivo text NOT NULL,
    estado text NOT NULL DEFAULT 'PENDIENTE_JEFATURA'
      CHECK (estado IN ('PENDIENTE_JEFATURA','APROBADA_JEFATURA','RECHAZADA_JEFATURA','RECHAZADA_CLIENTE','APLICADA')),
    aceptada_cliente boolean NOT NULL DEFAULT false, comentario text, responsable text,
    creado_en timestamptz NOT NULL DEFAULT now(), decidido_en timestamptz)$q$,v_sc);

  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.guias_remision (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    numero text NOT NULL, fecha date NOT NULL, lineas jsonb NOT NULL,
    estado text NOT NULL DEFAULT 'DESPACHADA', creado_en timestamptz NOT NULL DEFAULT now(), UNIQUE (id_pedido,numero))$q$,v_sc);

  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.recepciones (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_guia uuid NOT NULL,
    fecha date NOT NULL, lineas jsonb NOT NULL, creado_en timestamptz NOT NULL DEFAULT now())$q$,v_sc);

  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.facturas (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    numero text NOT NULL, fecha date NOT NULL, lineas jsonb NOT NULL,
    subtotal numeric(12,2) NOT NULL, igv numeric(12,2) NOT NULL, total numeric(12,2) NOT NULL,
    estado text NOT NULL DEFAULT 'EMITIDA', creado_en timestamptz NOT NULL DEFAULT now(), UNIQUE (id_pedido,numero))$q$,v_sc);

  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.cuentas_por_cobrar (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_factura uuid NOT NULL,
    monto numeric(12,2) NOT NULL, vencimiento date NOT NULL, saldo numeric(12,2) NOT NULL CHECK (saldo>=0),
    estado text NOT NULL DEFAULT 'PENDIENTE', creado_en timestamptz NOT NULL DEFAULT now())$q$,v_sc);

  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.cobros (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_cxc uuid NOT NULL,
    monto numeric(12,2) NOT NULL CHECK (monto>0), fecha date NOT NULL, medio text NOT NULL DEFAULT 'SIMULADO',
    creado_en timestamptz NOT NULL DEFAULT now())$q$,v_sc);

  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.conciliaciones (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    estado text NOT NULL, detalle jsonb NOT NULL, creado_en timestamptz NOT NULL DEFAULT now())$q$,v_sc);

  -- Bitácora: quién (agente, rol y persona), cuándo y qué. Solo altas.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.bitacora_eventos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL,
    agente text NOT NULL, rol text NOT NULL, actor text NOT NULL, accion text NOT NULL,
    detalle jsonb NOT NULL DEFAULT '{}'::jsonb, fecha_sim date,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  EXECUTE format($q$DROP TRIGGER IF EXISTS pc4_bitacora_inmutable ON %I.bitacora_eventos$q$,v_sc);
  EXECUTE format($q$CREATE TRIGGER pc4_bitacora_inmutable BEFORE UPDATE OR DELETE ON %I.bitacora_eventos
    FOR EACH ROW EXECUTE FUNCTION public.pc4_bitacora_solo_altas()$q$,v_sc);

  -- Calidad (QM): la producción asignada a un pedido solo puede prepararse y despacharse después de su liberación explícita.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.liberaciones_calidad (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid NOT NULL, id_plan text NOT NULL, id_producto text NOT NULL,
    cajas integer NOT NULL CHECK (cajas>0), fecha date NOT NULL, responsable text NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT now())$q$,v_sc);
  -- Transporte (TMS simulado): vehículo, ruta y ventana de cada guía; y la constancia de entrega (POD: quién recibe y a qué hora).
  EXECUTE format('ALTER TABLE %I.guias_remision ADD COLUMN IF NOT EXISTS transporte jsonb',v_sc);
  EXECUTE format('ALTER TABLE %I.recepciones ADD COLUMN IF NOT EXISTS constancia jsonb',v_sc);
  EXECUTE format('CREATE INDEX IF NOT EXISTS ix_bitacora_pedido ON %I.bitacora_eventos (id_pedido,creado_en)',v_sc);
  EXECUTE format('CREATE INDEX IF NOT EXISTS ix_guias_pedido ON %I.guias_remision (id_pedido)',v_sc);
  EXECUTE format('CREATE INDEX IF NOT EXISTS ix_facturas_pedido ON %I.facturas (id_pedido)',v_sc);
END;
$$;
REVOKE ALL ON FUNCTION public.demo_pc4_configurar(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.demo_pc4_configurar(uuid) TO postgres;

SELECT 'Recorrido postpedido instalado: public.demo_pc4_configurar(uuid)' AS estado;
