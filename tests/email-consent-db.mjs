import assert from "node:assert/strict";
import fs from "node:fs/promises";
// Test against a disposable Postgres WASM instance. No real appointments/emails.
const {PGlite} = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role;
create table public.clients(id uuid primary key default gen_random_uuid());
create table public.appointments(id uuid primary key default gen_random_uuid(), client_id uuid references public.clients);
create table public.legal_documents(id bigint generated always as identity primary key,
 kind text, lang text, title text, body_md text, version text, is_active boolean, published_at timestamptz);
create unique index legal_active on legal_documents(kind,lang) where is_active;
create unique index legal_version on legal_documents(kind,lang,version);
insert into legal_documents(kind,lang,title,body_md,version,is_active)
values ('privacy','ru','Policy','Original **2026-04-19**','2026-04-19',true),
       ('privacy','et','Policy','Original **2026-04-19**','2026-04-19',true);
create function public.public_book_chain(text,text,text,timestamptz,jsonb,text,uuid,text,text)
returns jsonb language plpgsql set search_path = public as $$
declare c uuid; a uuid;
begin
 if $1 = 'fail' then return '{"ok":false}'::jsonb; end if;
 if $6 <> 'public_site' or $7 is not null then raise exception 'incorrect source'; end if;
 insert into clients default values returning id into c;
 insert into appointments(client_id) values(c) returning id into a;
 return jsonb_build_object('ok',true,'client_id',c,'appointment_id',a);
end $$;
`);
const sql = await fs.readFile(new URL("../supabase/migrations/20261224112500_email_marketing_consent.sql",import.meta.url),"utf8");
await db.exec(sql);
const rows = async (q,params=[]) => (await db.query(q,params)).rows;
const book = async (name,email,consent) => (await rows("select public.public_book_chain_with_email_consent($1,'123','',now(),'[]',$2,'et',$3) as r",[name,email,consent]))[0].r;
assert.equal((await book('fail','test@example.invalid',true)).ok,false);
assert.equal((await book('test','invalid',true)).ok,false);
assert.equal((await rows("select count(*)::int as n from email_marketing_consents"))[0].n,0);
assert.equal((await book('test','test@example.invalid',false)).ok,true);
assert.equal((await rows("select count(*)::int as n from email_marketing_consents"))[0].n,0);
assert.equal((await book('test',' Test@Example.Invalid ',true)).ok,true);
assert.equal((await book('test','test@example.invalid',true)).ok,true);
let grants=await rows("select * from email_marketing_consents");
assert.equal(grants.length,2);
assert.equal(grants[0].email,'test@example.invalid');
assert.equal(grants[0].consent_version,'2026-12-24');
assert.equal(grants[0].lang,'et');
assert.equal((await rows("select marketing_email_unsubscribe($1) as r",[grants[0].unsubscribe_token]))[0].r,true);
assert.equal((await rows("select count(*)::int as n from email_marketing_consents where withdrawn_at is null"))[0].n,0);
assert.equal((await rows("select marketing_email_unsubscribe(gen_random_uuid()) as r"))[0].r,false);
assert.equal((await book('test','test@example.invalid',true)).ok,true);
assert.equal((await rows("select count(*)::int as n from email_marketing_consents where withdrawn_at is null"))[0].n,1);
assert.equal((await rows("select has_table_privilege('anon','email_marketing_consents','select') as read,has_table_privilege('anon','email_marketing_consents','insert') as write,has_table_privilege('authenticated','email_marketing_consents','select') as auth_read"))[0].read,false);
assert.equal((await rows("select has_table_privilege('anon','email_marketing_consents','insert') as write"))[0].write,false);
assert.equal((await rows("select has_table_privilege('authenticated','email_marketing_consents','select') as read"))[0].read,false);
assert.equal((await rows("select count(*)::int as n from legal_documents where is_active and version='2026-12-24'"))[0].n,2);
assert.equal((await rows("select count(*)::int as n from legal_documents where not is_active and version='2026-04-19'"))[0].n,2);
console.log("PASS: failed/no-opt-in bookings, explicit grants, normalization, revoke all, re-opt-in, private table, policy version history");
await db.close();
