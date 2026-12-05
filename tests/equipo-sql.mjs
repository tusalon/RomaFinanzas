// Prueba de supabase/fase1-equipo.sql en PGlite (no corre con npm test: necesita PGlite).
// Uso: node tests/equipo-sql.mjs <carpeta con node_modules/@electric-sql/pglite>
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
    create table public.profesionales (id bigint primary key, negocio_id uuid not null, nombre text, activo boolean, password text);
    create table public.reservas (id bigint primary key, negocio_id uuid not null, estado text, fecha text, profesional_id bigint);
    insert into public.negocios values ('${A}', true, 'activo', null), ('${B}', true, 'activo', null);
    insert into public.roma_finanzas_sessions (token_hash, negocio_id, expires_at) values
        (encode(extensions.digest('${TOKEN_A}', 'sha256'), 'hex'), '${A}', now() + interval '1 hour');
    insert into public.profesionales values (1, '${A}', 'Yuli', true, 'secreta'), (2, '${A}', 'Ana', false, 'otra'), (3, '${B}', 'De otro salon', true, 'x');
    insert into public.reservas values
        (10, '${A}', 'Completado', '2026-12-05', 1),
        (11, '${A}', 'Completado', '2026-12-05', null),
        (12, '${A}', 'Pendiente', '2026-12-06', 1),
        (13, '${B}', 'Completado', '2026-12-05', 3);
`);
const blindaje1 = leer('blindaje-01-servidor.sql');
await db.exec(blindaje1.slice(
    blindaje1.indexOf('create table if not exists public.roma_finanzas_llamadas'),
    blindaje1.indexOf('revoke all on function roma_finanzas_private.comprobar_sesion(text)')
));

await db.exec(leer('fase1-equipo.sql'));
await db.exec(leer('fase1-equipo.sql'));

const llamar = async (token) => (await db.query(`select public.equipo_roma_finanzas($1) as r`, [token])).rows[0].r;
const r = await llamar(TOKEN_A);
assert.equal(r.ok, true);
assert.deepEqual(r.profesionales, [{ id: 2, nombre: 'Ana', activo: false }, { id: 1, nombre: 'Yuli', activo: true }], 'solo las del salon, y nunca la contrasena');
assert.deepEqual(r.citas, [{ id: 10, profesional_id: '1' }], 'solo citas completadas con profesional, del salon de la sesion');
assert.deepEqual(await llamar('x'.repeat(64)), { ok: false, motivo: 'sesion_vencida' });
console.log('equipo-sql: OK');
