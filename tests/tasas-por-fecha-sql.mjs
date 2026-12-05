// Prueba de supabase/fase0-servidor-2-tasas.sql en PGlite (no corre con npm test: necesita PGlite).
// Uso: node tests/tasas-por-fecha-sql.mjs <carpeta con node_modules/@electric-sql/pglite>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const base = process.argv[2];
const pg = (p) => import(pathToFileURL(path.join(base, 'node_modules/@electric-sql/pglite', p)).href);
const { PGlite } = await pg('dist/index.js');
const { pgcrypto } = await pg('dist/contrib/pgcrypto.js');
const leer = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8');

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const TOKEN_A = 'a'.repeat(64);
const TOKEN_B = 'b'.repeat(64);

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
    create schema extensions;
    create extension pgcrypto schema extensions;
    create schema roma_finanzas_private;
    create role anon;
    create role authenticated;
    create table public.negocios (id uuid primary key, acceso_finanzas boolean, estado_finanzas text, fecha_vencimiento_finanzas timestamptz);
    create table public.roma_finanzas_sessions (token_hash text primary key, negocio_id uuid not null references public.negocios(id),
        created_at timestamptz not null default now(), last_seen_at timestamptz not null default now(), expires_at timestamptz not null, revoked_at timestamptz);
    create table public.roma_finanzas_config (negocio_id uuid primary key, main_currency text not null default 'CUP', rates jsonb not null default '{}');
    create table public.roma_finanzas_ingresos (negocio_id uuid not null, id text not null, date date not null,
        amount numeric(18,4) not null default 0, currency text not null default 'CUP', rate_to_main numeric(18,6) not null default 1,
        amount_main numeric(18,4) not null default 0, tip_amount numeric(18,4) not null default 0, tip_currency text not null default 'CUP',
        tip_rate_to_main numeric(18,6) not null default 1, tip_amount_main numeric(18,4) not null default 0,
        unit_cost_main numeric(18,4) not null default 0, profit_main numeric(18,4) not null default 0, margin numeric(9,4) not null default 0,
        updated_at timestamptz not null default now(), deleted_at timestamptz, version bigint not null default 1, primary key (negocio_id, id));
    create table public.roma_finanzas_gastos (negocio_id uuid not null, id text not null, date date not null,
        amount numeric(18,4) not null default 0, currency text not null default 'CUP', rate_to_main numeric(18,6) not null default 1,
        amount_main numeric(18,4) not null default 0, updated_at timestamptz not null default now(), deleted_at timestamptz,
        version bigint not null default 1, primary key (negocio_id, id));

    insert into public.negocios values ('${A}', true, 'activo', null), ('${B}', true, 'activo', null);
    insert into public.roma_finanzas_sessions (token_hash, negocio_id, expires_at) values
        (encode(extensions.digest('${TOKEN_A}', 'sha256'), 'hex'), '${A}', now() + interval '1 hour'),
        (encode(extensions.digest('${TOKEN_B}', 'sha256'), 'hex'), '${B}', now() + interval '1 hour');
`);

const blindaje1 = leer('blindaje-01-servidor.sql');
await db.exec(blindaje1.slice(
    blindaje1.indexOf('create table if not exists public.roma_finanzas_llamadas'),
    blindaje1.indexOf('revoke all on function roma_finanzas_private.comprobar_sesion(text)')
));

await db.exec(leer('fase0-servidor-2-tasas.sql'));
await db.exec(leer('fase0-servidor-2-tasas.sql')); // dos veces no rompe

// Salon A en CUP: USD a 400 de siempre; en noviembre a 350, y del 20 al 25 a 360.
// Un tramo con la tasa escrita mal se ignora.
await db.exec(`
    insert into public.roma_finanzas_config values
        ('${A}', 'CUP', '{"USD": 400, "MLC": 200, "EUR": 420, "historial": [
            {"moneda": "USD", "desde": "2026-11-01", "hasta": "2026-11-30", "tasa": 350},
            {"moneda": "USD", "desde": "2026-11-20", "hasta": "2026-11-25", "tasa": 360},
            {"moneda": "EUR", "desde": "2026-11-01", "hasta": "2026-11-30", "tasa": "no vale"}
        ]}'),
        ('${B}', 'USD', '{"USD": 400, "MLC": 200, "EUR": 420, "historial": [
            {"moneda": "USD", "desde": "2026-11-01", "hasta": "2026-11-30", "tasa": 350}
        ]}');
    -- Todo guardado por el servidor con la tasa de hoy (400), como pasa ahora.
    insert into public.roma_finanzas_ingresos (negocio_id, id, date, amount, currency, rate_to_main, amount_main,
        tip_amount, tip_currency, tip_rate_to_main, tip_amount_main, unit_cost_main, profit_main) values
        ('${A}', 'nov10', '2026-11-10', 10, 'USD', 400, 4000, 2, 'USD', 400, 800, 1000, 3000),
        ('${A}', 'nov22', '2026-11-22', 10, 'USD', 400, 4000, 0, 'USD', 400, 0, 0, 4000),
        ('${A}', 'dic02', '2026-12-02', 10, 'USD', 400, 4000, 0, 'USD', 400, 0, 0, 4000),
        ('${A}', 'cup', '2026-11-10', 3000, 'CUP', 1, 3000, 0, 'CUP', 1, 0, 0, 3000),
        ('${A}', 'eur', '2026-11-10', 10, 'EUR', 420, 4200, 0, 'EUR', 420, 0, 0, 4200),
        ('${B}', 'b-cup', '2026-11-10', 3500, 'CUP', 0.0025, 8.75, 0, 'CUP', 0.0025, 0, 0, 8.75);
    insert into public.roma_finanzas_gastos (negocio_id, id, date, amount, currency, rate_to_main, amount_main) values
        ('${A}', 'g-nov', '2026-11-15', 20, 'USD', 400, 8000),
        ('${A}', 'g-dic', '2026-12-01', 20, 'USD', 400, 8000);
`);

const fijar = async (token, tipo, ids) => (await db.query(
    `select public.fijar_tasas_por_fecha_roma_finanzas($1, $2, $3) as r`, [token, tipo, ids]
)).rows[0].r;
const fila = async (negocio, tabla, id) => (await db.query(
    `select rate_to_main::float as tasa, amount_main::float as importe, version::int as v from public.${tabla} where negocio_id = $1 and id = $2`,
    [negocio, id]
)).rows[0];

let r = await fijar(TOKEN_A, 'income', ['nov10', 'nov22', 'dic02', 'cup', 'eur', 'b-cup', 'no-existe']);
assert.equal(r.ok, true);
const porId = Object.fromEntries(r.filas.map((f) => [f.id, f]));
assert.deepEqual(Object.keys(porId).sort(), ['nov10', 'nov22'], 'solo los que cambian: diciembre, CUP y EUR mal escrito se quedan');
assert.equal(Number(porId.nov10.amount_main), 3500);
assert.equal(Number(porId.nov10.tip_amount_main), 700, 'la propina tambien');
assert.equal(Number(porId.nov10.profit_main), 2500, 'el costo del servicio no se toca');
assert.equal(Number(porId.nov10.version), 2);
assert.equal(Number(porId.nov22.amount_main), 3600, 'si dos tramos se pisan, manda el que empieza mas tarde');
assert.deepEqual(await fila(A, 'roma_finanzas_ingresos', 'eur'), { tasa: 420, importe: 4200, v: 1 });
assert.deepEqual(await fila(B, 'roma_finanzas_ingresos', 'b-cup'), { tasa: 0.0025, importe: 8.75, v: 1 }, 'nunca toca otro salon');

r = await fijar(TOKEN_A, 'income', ['nov10', 'nov22']);
assert.deepEqual(r, { ok: true, filas: [] }, 'la segunda vez no reescribe nada ni sube versiones');

r = await fijar(TOKEN_A, 'expense', ['g-nov', 'g-dic']);
assert.deepEqual(r.filas.map((f) => [f.id, Number(f.amount_main)]), [['g-nov', 7000]]);

// Salon en USD: un cobro en CUP de noviembre vale 3500 / 350 = 10 USD.
r = await fijar(TOKEN_B, 'income', ['b-cup']);
assert.equal(Number(r.filas[0].amount_main), 10);

assert.deepEqual(await fijar(TOKEN_A, 'otra-cosa', ['nov10']), { ok: false, motivo: 'tipo_desconocido' });
assert.deepEqual(await fijar('x'.repeat(64), 'income', ['nov10']), { ok: false, motivo: 'sesion_vencida' });
assert.deepEqual(await fijar(TOKEN_A, 'income', Array.from({ length: 1001 }, (_, i) => `x${i}`)), { ok: false, motivo: 'demasiadas_filas' });

console.log('tasas-por-fecha-sql: OK');
