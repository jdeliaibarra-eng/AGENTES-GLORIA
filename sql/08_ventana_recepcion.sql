-- VENTANA DE RECEPCIÓN DEL CLIENTE (horario en que puede recibir el pedido el día de la entrega).
-- Ejecutar UNA vez en el SQL Editor de Supabase. Es idempotente y no borra datos.
-- Sin este script el Agente Comercial sigue funcionando: simplemente no pregunta el horario
-- y Transporte usa su ventana por defecto (08:00-12:00).
--
-- cotizaciones.ventana_*            : horario de ESTA entrega (lo que dijo o confirmó el cliente).
-- direcciones_entrega.ventana_habitual_* : último horario confirmado en esa dirección; la próxima vez
--                                      el agente solo pide confirmarlo (como hace con la dirección).

ALTER TABLE public.cotizaciones
  ADD COLUMN IF NOT EXISTS ventana_desde text,
  ADD COLUMN IF NOT EXISTS ventana_hasta text,
  ADD COLUMN IF NOT EXISTS ventana_confirmada boolean NOT NULL DEFAULT false;

ALTER TABLE public.direcciones_entrega
  ADD COLUMN IF NOT EXISTS ventana_habitual_desde text,
  ADD COLUMN IF NOT EXISTS ventana_habitual_hasta text;

-- Las sesiones de demostración se crean con LIKE a partir de estas tablas; las ya creadas
-- se actualizan al abrirlas con esta función (el backend la llama en cada sesión).
CREATE OR REPLACE FUNCTION public.demo_ventana_configurar(p_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
DECLARE v_sc text := 'demo_' || replace(p_id::text,'-','');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = v_sc) THEN RETURN; END IF;
  EXECUTE format('ALTER TABLE %I.cotizaciones ADD COLUMN IF NOT EXISTS ventana_desde text, ADD COLUMN IF NOT EXISTS ventana_hasta text, ADD COLUMN IF NOT EXISTS ventana_confirmada boolean NOT NULL DEFAULT false', v_sc);
  EXECUTE format('ALTER TABLE %I.direcciones_entrega ADD COLUMN IF NOT EXISTS ventana_habitual_desde text, ADD COLUMN IF NOT EXISTS ventana_habitual_hasta text', v_sc);
END $f$;
REVOKE ALL ON FUNCTION public.demo_ventana_configurar(uuid) FROM PUBLIC, anon, authenticated;

SELECT 'Ventana de recepción preparada' AS estado;
