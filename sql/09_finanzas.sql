-- FINANZAS OPERATIVAS: cuentas por cobrar (entrega → factura → saldo → cobro) y cuentas por pagar (compra → recepción → factura de proveedor
-- → cotejo de tres vías → pago), más un extracto bancario SINTÉTICO para conciliar. Teoría: GE703 S13 (Finanzas operativas: «un evento, un registro
-- y una evidencia»; la prueba de entrega respalda la factura; abono no identificado se escala antes de aplicar; cotejo a tres vías con tolerancia;
-- quién autoriza el pago) y S5 (O2C/P2P: factura → CxC contra ingreso e impuesto; cobro → banco contra CxC; la regla de diseño: el agente no emite
-- documentos ni aprueba pagos sin permisos, controles y bitácora).
-- Ejecutar DESPUÉS de 01 a 08. Solo crea funciones en public: no toca tablas existentes ni simulaciones abiertas. Es seguro volver a ejecutarlo.
-- Datos sintéticos: proveedores, banco y plazos son supuestos propios del grupo (no vienen de las PPT).
-- Cada simulación crea estas tablas en SU esquema demo_<uuid> la primera vez que usa Finanzas (idempotente).

CREATE OR REPLACE FUNCTION public.finanzas_solo_altas() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'La bitácora de finanzas es de solo lectura: no se pueden modificar ni borrar eventos.';
END $f$;

CREATE OR REPLACE FUNCTION public.demo_finanzas_configurar(p_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  v_sc text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('finanzas-' || p_id::text, 0));
  SELECT esquema INTO v_sc FROM public.demo_sesiones WHERE id_sesion=p_id;
  IF v_sc IS NULL OR v_sc <> 'demo_' || replace(p_id::text,'-','') THEN
    RAISE EXCEPTION 'La sesión de demostración no está inicializada';
  END IF;
  -- Marcador: si la bitácora ya existe, la sesión ya tiene Finanzas y no se reinicia nada.
  IF to_regclass(format('%I.eventos_fin',v_sc)) IS NOT NULL THEN
    RETURN;
  END IF;

  -- Cuentas por cobrar -------------------------------------------------------------------------------------------------------------------
  -- Factura de cliente: nace de la prueba de entrega (constancia). Guarda líneas, importes sin y con IGV, vencimiento y las constancias que la respaldan.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.facturas_cliente (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_pedido uuid NOT NULL, id_cliente text NOT NULL,
    razon_social text NOT NULL, ruc text NOT NULL, lineas jsonb NOT NULL, subtotal numeric(14,2) NOT NULL, igv numeric(14,2) NOT NULL,
    total numeric(14,2) NOT NULL, saldo numeric(14,2) NOT NULL CHECK (saldo>=0), moneda text NOT NULL DEFAULT 'PEN', forma_pago text,
    condicion text NOT NULL CHECK (condicion IN ('ENTREGA_COMPLETA','AUTORIZADA_JEFATURA')), constancias jsonb NOT NULL, guias jsonb,
    fecha_emision date NOT NULL, fecha_vencimiento date NOT NULL,
    estado text NOT NULL DEFAULT 'EMITIDA' CHECK (estado IN ('EMITIDA','COBRADA_PARCIAL','COBRADA')), emitida_por text NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  -- Extracto bancario SINTÉTICO: abonos (entradas) y cargos (salidas). Lo que el banco informa, no lo que el ERP ya aplicó.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.movimientos_banco (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referencia text NOT NULL UNIQUE, tipo text NOT NULL CHECK (tipo IN ('ABONO','CARGO')),
    fecha date NOT NULL, importe numeric(14,2) NOT NULL CHECK (importe>0), contraparte text, ruc text, glosa text,
    estado text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE','APLICADO')), id_cobro uuid, id_pago uuid,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), aplicado_en timestamptz)$q$,v_sc);
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.cobros (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_factura uuid NOT NULL, id_pedido uuid NOT NULL,
    id_movimiento uuid NOT NULL, importe numeric(14,2) NOT NULL CHECK (importe>0), fecha date NOT NULL, aplicado_por text NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Cuentas por pagar --------------------------------------------------------------------------------------------------------------------
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.proveedores (
    id_proveedor text PRIMARY KEY, razon_social text NOT NULL, ruc text NOT NULL UNIQUE, estado text NOT NULL DEFAULT 'ACTIVO')$q$,v_sc);
  EXECUTE format($q$INSERT INTO %I.proveedores(id_proveedor,razon_social,ruc,estado) VALUES
    ('PR-01','Envases Andinos S.A.C. (sintético)','20600000011','ACTIVO'),
    ('PR-02','Acopio Lácteo del Sur S.A.C. (sintético)','20600000029','ACTIVO')
    ON CONFLICT (id_proveedor) DO NOTHING$q$,v_sc);
  -- Orden de compra: compromiso de compra (precio y cantidad autorizados). El id_pedido es opcional: relaciona la compra con el pedido de cliente que la origina.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.ordenes_compra (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_proveedor text NOT NULL, id_pedido uuid, lineas jsonb NOT NULL,
    total numeric(14,2) NOT NULL, estado text NOT NULL DEFAULT 'EMITIDA' CHECK (estado IN ('EMITIDA','RECIBIDA_PARCIAL','RECIBIDA')),
    fecha date NOT NULL, creada_por text NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.recepciones_compra (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_oc uuid NOT NULL, lineas jsonb NOT NULL, observacion text,
    fecha date NOT NULL, recibida_por text NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  -- Factura de proveedor: el cotejo de tres vías (OC, recepción, factura) decide si queda APROBADA o EN_REVISION. Un proveedor no repite número.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.facturas_proveedor (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL, id_proveedor text NOT NULL, id_oc uuid NOT NULL, lineas jsonb NOT NULL,
    subtotal numeric(14,2) NOT NULL, igv numeric(14,2) NOT NULL, total numeric(14,2) NOT NULL, saldo numeric(14,2) NOT NULL CHECK (saldo>=0),
    fecha_emision date NOT NULL, fecha_vencimiento date NOT NULL,
    estado text NOT NULL CHECK (estado IN ('EN_REVISION','APROBADA','RECHAZADA','PAGADA')), cotejo jsonb NOT NULL, corrige uuid, motivo text,
    revisada_por text, registrada_por text NOT NULL, creado_en timestamptz NOT NULL DEFAULT clock_timestamp(),
    actualizado_en timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE (id_proveedor,numero))$q$,v_sc);
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.pagos_proveedor (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numero text NOT NULL UNIQUE, id_factura uuid NOT NULL, id_movimiento uuid NOT NULL,
    importe numeric(14,2) NOT NULL CHECK (importe>0), fecha date NOT NULL, autorizado_por text NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);

  -- Bitácora inmutable (última tabla: marcador de instalación completa). Correlación: ID de pedido cuando existe; si no, la factura u orden de compra.
  EXECUTE format($q$CREATE TABLE IF NOT EXISTS %I.eventos_fin (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido uuid, referencia text, tipo text NOT NULL, origen text NOT NULL, destino text NOT NULL,
    estado text NOT NULL, resultado text NOT NULL, actor text NOT NULL, detalle jsonb, clave text UNIQUE, fecha_sim date NOT NULL,
    creado_en timestamptz NOT NULL DEFAULT clock_timestamp())$q$,v_sc);
  EXECUTE format('CREATE TRIGGER eventos_fin_solo_altas BEFORE UPDATE OR DELETE ON %I.eventos_fin FOR EACH ROW EXECUTE FUNCTION public.finanzas_solo_altas()',v_sc);
END $$;
