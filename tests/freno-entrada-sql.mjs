// Prueba de supabase/blindaje-04-freno-entrada.sql en PGlite (no corre con npm test: necesita PGlite).
// Uso: node tests/freno-entrada-sql.mjs <carpeta con node_modules/@electric-sql/pglite>
// Cada consulta va en su propia transaccion, como PostgREST: un error la deshace entera.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const base = process.argv[2];
const pg = (p) => import(pathToFileURL(path.join(base, 'node_modules/@electric-sql/pglite', p)).href);
const { PGlite } = await pg('dist/index.js');
const { pgcrypto } = await pg('dist/contrib/pgcrypto.js');
const leer = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8');

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(`
    create schema extensions;
    create extension pgcrypto schema extensions;
    create table public.negocios (id uuid primary key default gen_random_uuid(), slug text, nombre text, email text, telefono text,
        plan text, logo_url text, password_hash text, acceso_finanzas boolean, estado_finanzas text, fecha_vencimiento_finanzas timestamptz);
    create table public.roma_finanzas_login_attempts (username_normalized text primary key, failed_count integer not null default 0,
        window_started_at timestamptz not null default now(), locked_until timestamptz);
    create table public.roma_finanzas_sessions (token_hash text primary key, negocio_id uuid not null references public.negocios(id),
        created_at timestamptz not null default now(), last_seen_at timestamptz not null default now(), expires_at timestamptz not null, revoked_at timestamptz);
    insert into public.negocios (slug, nombre, password_hash, acceso_finanzas, estado_finanzas)
    values ('salon-a', 'Salon A', extensions.crypt('clave-buena', extensions.gen_salt('bf')), true, 'activo');
`);
const intentos = async () => (await db.query(`select coalesce(sum(failed_count), 0)::int as n from public.roma_finanzas_login_attempts`)).rows[0].n;
const entrar = async (clave) => {
    try {
        return await db.transaction(async (tx) => {
            const r = (await tx.query(`select public.login_roma_finanzas('salon-a', $1) as r`, [clave])).rows[0].r;
            const estado = (await tx.query(`select current_setting('response.status', true) as s`)).rows[0].s;
            return { r, estado };
        });
    } catch (e) { return { error: e.message }; }
};

// Version actual (la de la base): el fallo no queda anotado.
await db.exec(leer('fix-bcrypt-2b-login.sql'));
assert.match((await entrar('mala')).error, /incorrectos/);
assert.equal(await intentos(), 0, 'la version vieja deberia perder el intento');

// Con el blindaje 4: se anota, responde 403 y a los 8 fallos bloquea incluso la clave buena.
await db.exec(leer('blindaje-04-freno-entrada.sql'));
await db.exec(leer('blindaje-04-freno-entrada.sql')); // dos veces no rompe
const fallo = await entrar('mala');
assert.equal(fallo.estado, '403');
assert.equal(fallo.r.message, 'Usuario o contrasena incorrectos.');
assert.equal(await intentos(), 1);
const ok = await entrar('clave-buena');
assert.ok(ok.r.token && ok.r.business.slug === 'salon-a', 'la clave buena entra');
assert.equal(await intentos(), 0, 'entrar bien borra los fallos');
for (let i = 0; i < 8; i++) await entrar('mala');
assert.match((await entrar('clave-buena')).error, /Demasiados intentos/);

// La guardia no toca una funcion distinta.
await db.exec(`create or replace function public.login_roma_finanzas(p_username text, p_password text) returns jsonb language sql as $$ select '{}'::jsonb $$`);
await assert.rejects(db.exec(leer('blindaje-04-freno-entrada.sql')), /no es la esperada/);
console.log('freno-entrada-sql: OK');
