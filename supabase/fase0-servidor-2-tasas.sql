-- Fase 0, servidor, parte 2: la tasa por fecha (5 de diciembre de 2026).
--
-- Comprobado en produccion el 05-12-2026: el guardado de un cobro
-- (apply_roma_finanzas_change_impl, rama save_income) conserva la tasa que el
-- cobro ya tenia, y a uno nuevo le pone la tasa de HOY de config.rates. Las
-- tasas por fechas (config.rates.historial) solo vivian en el telefono: al
-- recargar, los cobros y gastos volvian a la tasa vieja. 12 de 95 salones usan
-- tasas por fecha.
--
-- Solo AÑADE dos funciones; no cambia ninguna de las que ya existen.
--
-- roma_finanzas_private.tasa_en_fecha(rates, moneda, fecha)
--   La misma regla que la app (utils/finance.js, getTasaEnFecha): CUP vale 1;
--   si hay un tramo de esa moneda que cubre la fecha, el que empieza mas tarde;
--   si no, la tasa de siempre.
--
-- fijar_tasas_por_fecha_roma_finanzas(p_token, p_tipo, p_ids)
--   Rehace con esa regla el dinero de los cobros ('income') o gastos
--   ('expense') de la lista. Igual que la app: el costo del servicio no se
--   toca, y solo se escriben las filas cuyo importe cambia de verdad.
--
-- Pasa por roma_finanzas_private.comprobar_sesion (blindaje 1) y nunca aborta:
-- cualquier error vuelve como {ok:false}. Se puede correr dos veces.

begin;

do $$
begin
    if to_regprocedure('roma_finanzas_private.comprobar_sesion(text)') is null then
        raise exception 'Falta roma_finanzas_private.comprobar_sesion (blindaje 1). No se cambio nada.';
    end if;
end
$$;

create or replace function roma_finanzas_private.tasa_en_fecha(p_rates jsonb, p_moneda text, p_fecha date)
returns numeric
language sql
stable
set search_path = public, pg_temp
as $$
    select case
        when p_moneda = 'CUP' then 1::numeric
        else coalesce(
            (
                select (t->>'tasa')::numeric
                from jsonb_array_elements(
                    case when jsonb_typeof(p_rates->'historial') = 'array' then p_rates->'historial' else '[]'::jsonb end
                ) t
                where t->>'moneda' = p_moneda
                  and t->>'desde' <= to_char(p_fecha, 'YYYY-MM-DD')
                  and to_char(p_fecha, 'YYYY-MM-DD') <= t->>'hasta'
                  and t->>'tasa' ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                  and (t->>'tasa')::numeric > 0
                order by t->>'desde' desc
                limit 1
            ),
            case when p_rates->>p_moneda ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' then (p_rates->>p_moneda)::numeric end
        )
    end;
$$;

revoke all on function roma_finanzas_private.tasa_en_fecha(jsonb, text, date) from public, anon, authenticated;

create or replace function public.fijar_tasas_por_fecha_roma_finanzas(p_token text, p_tipo text, p_ids text[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_sesion jsonb;
    v_negocio uuid;
    v_rates jsonb;
    v_principal text;
    v_filas jsonb;
begin
    v_sesion := roma_finanzas_private.comprobar_sesion(p_token);
    if not coalesce((v_sesion->>'ok')::boolean, false) then
        return v_sesion;
    end if;
    v_negocio := (v_sesion->>'negocio_id')::uuid;

    if p_tipo not in ('income', 'expense') then
        return jsonb_build_object('ok', false, 'motivo', 'tipo_desconocido');
    end if;
    if coalesce(array_length(p_ids, 1), 0) = 0 then
        return jsonb_build_object('ok', true, 'filas', '[]'::jsonb);
    end if;
    if array_length(p_ids, 1) > 1000 then
        return jsonb_build_object('ok', false, 'motivo', 'demasiadas_filas');
    end if;

    select c.rates, coalesce(c.main_currency, 'CUP')
    into v_rates, v_principal
    from public.roma_finanzas_config c
    where c.negocio_id = v_negocio;
    if v_rates is null then
        return jsonb_build_object('ok', true, 'filas', '[]'::jsonb);
    end if;

    if p_tipo = 'income' then
        with calculo as (
            select i.negocio_id,
                   i.id,
                   roma_finanzas_private.tasa_en_fecha(v_rates, coalesce(i.currency, v_principal), i.date)
                       / nullif(roma_finanzas_private.tasa_en_fecha(v_rates, v_principal, i.date), 0) as tasa,
                   roma_finanzas_private.tasa_en_fecha(v_rates, coalesce(i.tip_currency, i.currency, v_principal), i.date)
                       / nullif(roma_finanzas_private.tasa_en_fecha(v_rates, v_principal, i.date), 0) as tasa_propina
            from public.roma_finanzas_ingresos i
            where i.negocio_id = v_negocio
              and i.id = any(p_ids)
              and i.deleted_at is null
        ),
        nuevo as (
            select c.negocio_id,
                   c.id,
                   c.tasa,
                   c.tasa_propina,
                   round(i.amount * c.tasa, 4) as amount_main,
                   round(greatest(i.tip_amount, 0) * c.tasa_propina, 4) as tip_amount_main,
                   i.unit_cost_main
            from calculo c
            join public.roma_finanzas_ingresos i on i.negocio_id = c.negocio_id and i.id = c.id
            where c.tasa > 0
              and c.tasa_propina > 0
              and (abs(round(i.amount * c.tasa, 4) - i.amount_main) > 0.005
                   or abs(round(greatest(i.tip_amount, 0) * c.tasa_propina, 4) - i.tip_amount_main) > 0.005)
        ),
        hechos as (
            update public.roma_finanzas_ingresos i
            set rate_to_main = n.tasa,
                amount_main = n.amount_main,
                tip_rate_to_main = n.tasa_propina,
                tip_amount_main = n.tip_amount_main,
                profit_main = round(n.amount_main - n.unit_cost_main, 4),
                margin = case
                    when n.amount_main > 0
                        then greatest(least(round(((n.amount_main - n.unit_cost_main) / n.amount_main) * 100, 4), 99999), -99999)
                    else 0
                end,
                updated_at = now(),
                version = i.version + 1
            from nuevo n
            where i.negocio_id = n.negocio_id and i.id = n.id
            returning i.id, i.rate_to_main, i.amount_main, i.tip_rate_to_main, i.tip_amount_main,
                      i.profit_main, i.margin, i.version, i.updated_at
        )
        select coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb) into v_filas from hechos h;
    else
        with calculo as (
            select g.negocio_id,
                   g.id,
                   roma_finanzas_private.tasa_en_fecha(v_rates, coalesce(g.currency, v_principal), g.date)
                       / nullif(roma_finanzas_private.tasa_en_fecha(v_rates, v_principal, g.date), 0) as tasa
            from public.roma_finanzas_gastos g
            where g.negocio_id = v_negocio
              and g.id = any(p_ids)
              and g.deleted_at is null
        ),
        hechos as (
            update public.roma_finanzas_gastos g
            set rate_to_main = c.tasa,
                amount_main = round(g.amount * c.tasa, 4),
                updated_at = now(),
                version = g.version + 1
            from calculo c
            where g.negocio_id = c.negocio_id
              and g.id = c.id
              and c.tasa > 0
              and abs(round(g.amount * c.tasa, 4) - g.amount_main) > 0.005
            returning g.id, g.rate_to_main, g.amount_main, g.version, g.updated_at
        )
        select coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb) into v_filas from hechos h;
    end if;

    return jsonb_build_object('ok', true, 'filas', v_filas);
exception when others then
    return jsonb_build_object('ok', false, 'motivo', 'error', 'detalle', sqlerrm);
end;
$$;

revoke all on function public.fijar_tasas_por_fecha_roma_finanzas(text, text, text[]) from public;
grant execute on function public.fijar_tasas_por_fecha_roma_finanzas(text, text, text[]) to anon, authenticated;

commit;

-- Comprobacion: deben salir las dos.
select n.nspname || '.' || p.proname as funcion
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where p.proname in ('tasa_en_fecha', 'fijar_tasas_por_fecha_roma_finanzas')
order by 1;
