-- Fase 0, parte del servidor (5 de diciembre de 2026).
--
-- Solo AÑADE dos funciones; no cambia ninguna de las que ya existen.
-- Comprobado el 05-12-2026 con md5: en produccion apply_roma_finanzas_change y
-- load_roma_finanzas son los envoltorios de los incidentes de agosto, y la
-- logica de verdad vive en las funciones *_impl. Por eso no se reescribe nada:
-- se agrega al lado.
--
-- 1. cobros_de_reservas_roma_finanzas(p_token)
--    La hora del cobro y la moneda de cada cita del salon, con la sesion de
--    Finanzas. Hasta ahora la app las leia de la tabla reservas con la clave
--    publica, y esa lectura se va a cerrar (RLS de reservas). La app nueva usa
--    esta funcion; si no existe, sigue leyendo como antes.
--
-- 2. aplicar_ficha_a_cobros_roma_finanzas(p_token, p_ids)
--    A los cobros SIN costo les pone el de la ficha vigente en su fecha,
--    calculado aqui. El guardado normal de un cobro conserva su costo si no
--    cambian el servicio ni la fecha, asi que "aplicar a cobros anteriores" se
--    veia en el telefono pero se perdia al recargar. Un cobro que ya tenia
--    costo no se toca: es la foto de su dia.
--
-- Las dos pasan por roma_finanzas_private.comprobar_sesion (blindaje 1): freno
-- de llamadas por sesion y, con sesion mala, respuesta {ok:false} sin abortar.
-- Un error inesperado tambien vuelve como {ok:false}: ninguna llamada puede
-- dejar una transaccion abortada (blindaje 3).
--
-- Se puede correr dos veces sin problema.

begin;

do $$
begin
    if to_regprocedure('roma_finanzas_private.comprobar_sesion(text)') is null then
        raise exception 'Falta roma_finanzas_private.comprobar_sesion (blindaje 1). No se cambio nada.';
    end if;
end
$$;

create or replace function public.cobros_de_reservas_roma_finanzas(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_sesion jsonb;
    v_negocio uuid;
    v_cobros jsonb;
begin
    v_sesion := roma_finanzas_private.comprobar_sesion(p_token);
    if not coalesce((v_sesion->>'ok')::boolean, false) then
        return v_sesion;
    end if;
    v_negocio := (v_sesion->>'negocio_id')::uuid;

    -- moneda_cobrada se lee con to_jsonb: si la columna no existiera, sale null
    -- en vez de fallar.
    select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id,
               'cobro_registrado_at', x.cobro_registrado_at,
               'moneda_cobrada', x.moneda_cobrada
           )), '[]'::jsonb)
    into v_cobros
    from (
        select r.id,
               r.cobro_registrado_at,
               to_jsonb(r)->>'moneda_cobrada' as moneda_cobrada
        from public.reservas r
        where r.negocio_id = v_negocio
          and (r.cobro_registrado_at is not null or to_jsonb(r)->>'moneda_cobrada' is not null)
        order by r.cobro_registrado_at desc nulls last
        limit 5000
    ) x;

    return jsonb_build_object('ok', true, 'cobros', v_cobros);
exception when others then
    return jsonb_build_object('ok', false, 'motivo', 'error', 'detalle', sqlerrm);
end;
$$;

revoke all on function public.cobros_de_reservas_roma_finanzas(text) from public;
grant execute on function public.cobros_de_reservas_roma_finanzas(text) to anon, authenticated;

create or replace function public.aplicar_ficha_a_cobros_roma_finanzas(p_token text, p_ids text[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_sesion jsonb;
    v_negocio uuid;
    v_cobros jsonb;
begin
    v_sesion := roma_finanzas_private.comprobar_sesion(p_token);
    if not coalesce((v_sesion->>'ok')::boolean, false) then
        return v_sesion;
    end if;
    v_negocio := (v_sesion->>'negocio_id')::uuid;

    if coalesce(array_length(p_ids, 1), 0) = 0 then
        return jsonb_build_object('ok', true, 'cobros', '[]'::jsonb);
    end if;
    -- La app manda como mucho los cobros de un servicio (maximo medido: 119).
    if array_length(p_ids, 1) > 500 then
        return jsonb_build_object('ok', false, 'motivo', 'demasiados_cobros');
    end if;

    with candidatos as (
        select i.negocio_id,
               i.id,
               f.id as ficha_id,
               greatest(coalesce((f.totals->>'totalCostMain')::numeric, 0), 0) as costo
        from public.roma_finanzas_ingresos i
        cross join lateral (
            select f.id, f.totals
            from public.roma_finanzas_fichas_costo f
            where f.negocio_id = i.negocio_id
              and f.service_id = i.service_id
              and f.deleted_at is null
              and f.effective_from <= i.date
            order by f.effective_from desc, f.created_at desc
            limit 1
        ) f
        where i.negocio_id = v_negocio
          and i.id = any(p_ids)
          and i.deleted_at is null
          and coalesce(i.unit_cost_main, 0) = 0
    ),
    hechos as (
        update public.roma_finanzas_ingresos i
        set unit_cost_main = c.costo,
            cost_sheet_id = c.ficha_id,
            profit_main = round(i.amount_main - c.costo, 4),
            margin = case
                when i.amount_main > 0
                    then greatest(least(round(((i.amount_main - c.costo) / i.amount_main) * 100, 4), 99999), -99999)
                else 0
            end,
            updated_at = now(),
            version = i.version + 1
        from candidatos c
        where i.negocio_id = c.negocio_id
          and i.id = c.id
          and c.costo > 0
        returning i.id, i.unit_cost_main, i.cost_sheet_id, i.profit_main, i.margin, i.version, i.updated_at
    )
    select coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb)
    into v_cobros
    from hechos h;

    return jsonb_build_object('ok', true, 'cobros', v_cobros);
exception when others then
    return jsonb_build_object('ok', false, 'motivo', 'error', 'detalle', sqlerrm);
end;
$$;

revoke all on function public.aplicar_ficha_a_cobros_roma_finanzas(text, text[]) from public;
grant execute on function public.aplicar_ficha_a_cobros_roma_finanzas(text, text[]) to anon, authenticated;

commit;

-- Comprobacion: deben salir las dos funciones nuevas. Las dos *_impl son las
-- que guardan y cargan de verdad; su md5 dice que version hay instalada.
select p.proname, md5(replace(p.prosrc, chr(13), '')) as md5
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
      'cobros_de_reservas_roma_finanzas',
      'aplicar_ficha_a_cobros_roma_finanzas',
      'apply_roma_finanzas_change_impl',
      'load_roma_finanzas_impl'
  )
order by 1;
