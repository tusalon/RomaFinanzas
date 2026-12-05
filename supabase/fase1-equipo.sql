-- Fase 1: pagos a profesionales (5 de diciembre de 2026).
--
-- Solo AÑADE una funcion; no cambia ninguna de las que ya existen.
--
-- equipo_roma_finanzas(p_token)
--   Las profesionales del salon y quien atendio cada cita completada, con la
--   sesion de Finanzas. load_roma_finanzas no trae la profesional de las
--   citas, y leer las tablas con la clave publica no es el camino (se van a
--   cerrar). La app solo la llama si la duena activa los pagos al equipo:
--   muchas trabajan solas y no la necesitan.
--
-- Pasa por roma_finanzas_private.comprobar_sesion (blindaje 1) y nunca aborta.
-- Se puede correr dos veces.

begin;

do $$
begin
    if to_regprocedure('roma_finanzas_private.comprobar_sesion(text)') is null then
        raise exception 'Falta roma_finanzas_private.comprobar_sesion (blindaje 1). No se cambio nada.';
    end if;
end
$$;

create or replace function public.equipo_roma_finanzas(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_sesion jsonb;
    v_negocio uuid;
    v_profesionales jsonb;
    v_citas jsonb;
begin
    v_sesion := roma_finanzas_private.comprobar_sesion(p_token);
    if not coalesce((v_sesion->>'ok')::boolean, false) then
        return v_sesion;
    end if;
    v_negocio := (v_sesion->>'negocio_id')::uuid;

    select coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id,
               'nombre', p.nombre,
               'activo', coalesce((to_jsonb(p)->>'activo')::boolean, true)
           ) order by p.nombre), '[]'::jsonb)
    into v_profesionales
    from public.profesionales p
    where p.negocio_id = v_negocio;

    select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id,
               'profesional_id', x.profesional_id
           )), '[]'::jsonb)
    into v_citas
    from (
        select r.id, to_jsonb(r)->>'profesional_id' as profesional_id
        from public.reservas r
        where r.negocio_id = v_negocio
          and r.estado = 'Completado'
          and to_jsonb(r)->>'profesional_id' is not null
        order by r.fecha desc
        limit 3000
    ) x;

    return jsonb_build_object('ok', true, 'profesionales', v_profesionales, 'citas', v_citas);
exception when others then
    return jsonb_build_object('ok', false, 'motivo', 'error', 'detalle', sqlerrm);
end;
$$;

revoke all on function public.equipo_roma_finanzas(text) from public;
grant execute on function public.equipo_roma_finanzas(text) to anon, authenticated;

commit;

-- Comprobacion: debe salir una fila.
select p.proname
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'equipo_roma_finanzas';
