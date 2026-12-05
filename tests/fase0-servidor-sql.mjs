// Prueba de supabase/fase0-servidor.sql en PGlite (no corre con npm test: necesita PGlite).
// Uso: node tests/fase0-servidor-sql.mjs <carpeta con node_modules/@electric-sql/pglite>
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
    create table public.reservas (id bigint primary key, negocio_id uuid not null, estado text, fecha text, cobro_registrado_at timestamptz);
    create table public.roma_finanzas_fichas_costo (negocio_id uuid not null, id text not null, service_id text, totals jsonb not null default '{}',
        effective_from date not null default current_date, created_at timestamptz not null default now(), deleted_at timestamptz, primary key (negocio_id, id));
    create table public.roma_finanzas_ingresos (negocio_id uuid not null, id text not null, date date not null, service_id text,
        amount_main numeric(18,4) not null default 0, unit_cost_main numeric(18,4) not null default 0, profit_main numeric(18,4) not null default 0,
        margin numeric(9,4) not null default 0, cost_sheet_id text, updated_at timestamptz not null default now(), deleted_at timestamptz,
        version bigint not null default 1, primary key (negocio_id, id));

    insert into public.negocios values ('${A}', true, 'activo', null), ('${B}', true, 'activo', null);
    insert into public.roma_finanzas_sessions (token_hash, negocio_id, expires_at) values
        (encode(extensions.digest('${TOKEN_A}', 'sha256'), 'hex'), '${A}', now() + interval '1 hour'),
        (encode(extensions.digest('${TOKEN_B}', 'sha256'), 'hex'), '${B}', now() + interval '1 hour');
`);

// La comprobacion de sesion real del blindaje 1 (tabla de llamadas, limite y comprobar_sesion).
const blindaje1 = leer('blindaje-01-servidor.sql');
const trozo = blindaje1.slice(
    blindaje1.indexOf('create table if not exists public.roma_finanzas_llamadas'),
    blindaje1.indexOf('revoke all on function roma_finanzas_private.comprobar_sesion(text)')
);
await db.exec(trozo);

const llamar = async (sql, params) => (await db.query(sql, params)).rows[0].r;

// Sin la comprobacion de sesion, el SQL se niega y no cambia nada.
const sinBlindaje = new PGlite({ extensions: { pgcrypto } });
await sinBlindaje.exec('create role anon; create role authenticated;');
await assert.rejects(sinBlindaje.exec(leer('fase0-servidor.sql')), /Falta roma_finanzas_private.comprobar_sesion/);

await db.exec(leer('fase0-servidor.sql'));
await db.exec(leer('fase0-servidor.sql')); // dos veces no rompe

// ---- 1. Cobros de reservas: solo los del salon de la sesion ----
await db.exec(`
    insert into public.reservas values
        (1, '${A}', 'Completado', '2026-12-01', '2026-12-01 15:00-05'),
        (2, '${A}', 'Completado', '2026-12-02', null),
        (3, '${B}', 'Completado', '2026-12-02', '2026-12-02 10:00-05');
`);
let r = await llamar(`select public.cobros_de_reservas_roma_finanzas($1) as r`, [TOKEN_A]);
assert.equal(r.ok, true);
assert.deepEqual(r.cobros.map((c) => c.id), [1], 'sin moneda_cobrada en la tabla, igual responde; nada del otro salon');
assert.equal(r.cobros[0].moneda_cobrada, null);

await db.exec(`alter table public.reservas add column moneda_cobrada text; update public.reservas set moneda_cobrada = 'USD' where id in (2, 3);`);
r = await llamar(`select public.cobros_de_reservas_roma_finanzas($1) as r`, [TOKEN_A]);
assert.deepEqual(r.cobros.map((c) => [c.id, c.moneda_cobrada]).sort(), [[1, null], [2, 'USD']]);

r = await llamar(`select public.cobros_de_reservas_roma_finanzas($1) as r`, ['x'.repeat(64)]);
assert.deepEqual(r, { ok: false, motivo: 'sesion_vencida' }, 'token que no existe: respuesta normal, sin excepcion');

// ---- 2. Aplicar ficha a cobros sin costo ----
await db.exec(`
    insert into public.roma_finanzas_fichas_costo (negocio_id, id, service_id, totals, effective_from) values
        ('${A}', 'f-vieja', 'manicura', '{"totalCostMain": 500}', '2026-11-01'),
        ('${A}', 'f-nueva', 'manicura', '{"totalCostMain": 800}', '2026-12-03'),
        ('${B}', 'f-otro', 'manicura', '{"totalCostMain": 999}', '2026-11-01');
    insert into public.roma_finanzas_ingresos (negocio_id, id, date, service_id, amount_main, unit_cost_main, cost_sheet_id) values
        ('${A}', 'sin-costo-nov', '2026-11-20', 'manicura', 3000, 0, null),
        ('${A}', 'sin-costo-dic', '2026-12-04', 'manicura', 3000, 0, null),
        ('${A}', 'con-costo', '2026-12-04', 'manicura', 3000, 450, 'f-vieja'),
        ('${A}', 'antes-de-fichas', '2026-10-01', 'manicura', 3000, 0, null),
        ('${A}', 'otro-servicio', '2026-12-04', 'pelo', 3000, 0, null),
        ('${B}', 'del-otro-salon', '2026-12-04', 'manicura', 3000, 0, null);
`);
const ids = ['sin-costo-nov', 'sin-costo-dic', 'con-costo', 'antes-de-fichas', 'otro-servicio', 'del-otro-salon', 'no-existe'];
r = await llamar(`select public.aplicar_ficha_a_cobros_roma_finanzas($1, $2) as r`, [TOKEN_A, ids]);
assert.equal(r.ok, true);
const porId = Object.fromEntries(r.cobros.map((c) => [c.id, c]));
assert.deepEqual(Object.keys(porId).sort(), ['sin-costo-dic', 'sin-costo-nov']);
assert.equal(Number(porId['sin-costo-nov'].unit_cost_main), 500, 'la ficha vigente en noviembre');
assert.equal(porId['sin-costo-nov'].cost_sheet_id, 'f-vieja');
assert.equal(Number(porId['sin-costo-dic'].unit_cost_main), 800, 'la ficha vigente en diciembre');
assert.equal(Number(porId['sin-costo-dic'].profit_main), 2200);
assert.equal(Number(porId['sin-costo-dic'].margin), 73.3333);
assert.equal(Number(porId['sin-costo-dic'].version), 2, 'sube la version para que el telefono no choque');

const fila = async (negocio, id) => (await db.query(`select unit_cost_main::float as c, version::int as v from public.roma_finanzas_ingresos where negocio_id = $1 and id = $2`, [negocio, id])).rows[0];
assert.deepEqual(await fila(A, 'con-costo'), { c: 450, v: 1 }, 'un cobro con costo no se toca');
assert.deepEqual(await fila(B, 'del-otro-salon'), { c: 0, v: 1 }, 'nunca toca otro salon');
assert.deepEqual(await fila(A, 'antes-de-fichas'), { c: 0, v: 1 }, 'sin ficha vigente en su fecha, se queda igual');

r = await llamar(`select public.aplicar_ficha_a_cobros_roma_finanzas($1, $2) as r`, [TOKEN_A, ids]);
assert.deepEqual(r, { ok: true, cobros: [] }, 'la segunda vez ya no hay nada sin costo');

r = await llamar(`select public.aplicar_ficha_a_cobros_roma_finanzas($1, $2) as r`, [TOKEN_A, Array.from({ length: 501 }, (_, i) => `x${i}`)]);
assert.deepEqual(r, { ok: false, motivo: 'demasiados_cobros' });

// Un dato raro en la ficha no aborta nada: vuelve como respuesta normal.
await db.exec(`
    insert into public.roma_finanzas_fichas_costo (negocio_id, id, service_id, totals, effective_from) values ('${A}', 'f-rara', 'pelo', '{"totalCostMain": "no es numero"}', '2026-11-01');
`);
r = await llamar(`select public.aplicar_ficha_a_cobros_roma_finanzas($1, $2) as r`, [TOKEN_A, ['otro-servicio']]);
assert.equal(r.ok, false);
assert.equal(r.motivo, 'error');
assert.deepEqual(await fila(A, 'otro-servicio'), { c: 0, v: 1 });

// Sin acceso a Finanzas: no hace nada.
await db.exec(`update public.negocios set estado_finanzas = 'vencido' where id = '${A}'`);
r = await llamar(`select public.aplicar_ficha_a_cobros_roma_finanzas($1, $2) as r`, [TOKEN_A, ['sin-costo-nov']]);
assert.deepEqual(r, { ok: false, motivo: 'sin_acceso' });

console.log('fase0-servidor-sql: OK');
