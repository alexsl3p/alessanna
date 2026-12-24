-- Only explicit email opt-in submitted with a successful public booking.
-- Cookie consent, existing addresses and unselected boxes never create permission.
begin;

create table public.email_marketing_consents (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null unique references public.appointments(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  email text not null check (length(email) <= 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  consent_version text not null,
  consent_text text not null,
  lang text not null check (lang in ('ru','et','en')),
  granted_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  unsubscribe_token uuid not null unique default gen_random_uuid()
);
alter table public.email_marketing_consents enable row level security;
revoke all on public.email_marketing_consents from public, anon, authenticated;
grant select, update on public.email_marketing_consents to service_role;
create index email_marketing_consents_email_idx on public.email_marketing_consents(email, granted_at desc);

-- The public wrapper has exactly the same booking behavior as the existing
-- RPC and fixes source/actor to public_site/NULL. No direct insert/read grants
-- are given on the sensitive consent table. Search path is deliberately empty.
create function public.public_book_chain_with_email_consent(
  p_client_name text,
  p_client_phone text,
  p_client_note text,
  p_start_at timestamptz,
  p_items jsonb,
  p_client_email text,
  p_lang text,
  p_email_consent boolean
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_client_email,'')));
  v_lang text := case when p_lang in ('ru','et','en') then p_lang else 'et' end;
  v_result jsonb;
  v_consent_text text;
begin
  if p_email_consent is true and
     (length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    return jsonb_build_object('ok',false,'error','invalid_email_consent');
  end if;
  v_result := public.public_book_chain(p_client_name,p_client_phone,p_client_note,
    p_start_at,p_items,'public_site',null,p_client_email,v_lang);
  if p_email_consent is true and (v_result->>'ok')::boolean is true then
    v_consent_text := case v_lang
      when 'ru' then 'Я согласен(на) получать поздравления, новости и предложения AlesSanna по e-mail.'
      when 'et' then 'Nõustun saama AlesSanna õnnitlusi, uudiseid ja pakkumisi e-posti teel.'
      else 'I agree to receive holiday greetings, news and offers from AlesSanna by email.' end;
    insert into public.email_marketing_consents(appointment_id,client_id,email,consent_version,consent_text,lang)
    values ((v_result->>'appointment_id')::uuid,(v_result->>'client_id')::uuid,
            v_email,'2026-12-24',v_consent_text,v_lang);
  end if;
  return v_result;
end;
$$;
revoke all on function public.public_book_chain_with_email_consent(text,text,text,timestamptz,jsonb,text,text,boolean) from public;
grant execute on function public.public_book_chain_with_email_consent(text,text,text,timestamptz,jsonb,text,text,boolean) to anon,authenticated,service_role;

-- Per-recipient random token; never reveal an email or other data in response.
-- Revoke all active existing grants for that address, not just one booking.
create function public.marketing_email_unsubscribe(p_token uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare v_email text;
begin
  select email into v_email from public.email_marketing_consents
    where unsubscribe_token=p_token;
  if v_email is null then return false; end if;
  update public.email_marketing_consents set withdrawn_at=now()
    where email=v_email and withdrawn_at is null;
  return true;
end;
$$;
revoke all on function public.marketing_email_unsubscribe(uuid) from public;
grant execute on function public.marketing_email_unsubscribe(uuid) to anon,authenticated,service_role;

-- Publish a new version while retaining previous versions and their unchanged text.
with old_docs as (
  update public.legal_documents set is_active=false
  where kind='privacy' and lang in ('ru','et') and is_active
  returning kind,lang,title,body_md,version
)
insert into public.legal_documents(kind,lang,title,body_md,version,is_active,published_at)
select kind,lang,title,
       replace(body_md, '**'||version||'**', '**2026-12-24**') ||
       case lang when 'ru' then E'\n\n## Поздравления и новости по e-mail\n\nТолько при отдельном добровольном согласии во время записи мы используем указанный e-mail для поздравлений, новостей и предложений AlesSanna. Согласие не требуется для записи и не связано с принятием cookie. Мы сохраняем адрес, время и текст согласия, его версию и связь с записью для подтверждения выбора. Рассылки прекращаются после отзыва согласия. Данные согласия хранятся до отзыва и в объёме, необходимом для подтверждения согласия или отзыва. Для отправки писем используется почта салона. Отозвать согласие можно бесплатно в любой момент по ссылке в письме или написав на alessanna.ilusalong@gmail.com. Это не влияет на запись и сервисные уведомления.\n'
       else E'\n\n## Õnnitlused ja uudised e-posti teel\n\nKasutame broneeringul antud e-posti aadressi AlesSanna õnnitluste, uudiste ja pakkumiste saatmiseks ainult eraldi vabatahtliku nõusoleku alusel. Nõusolek ei ole broneerimise tingimus ega ole seotud küpsistega nõustumisega. Valiku tõendamiseks salvestame aadressi, nõusoleku aja, teksti, versiooni ja seose broneeringuga. Pärast nõusoleku tagasivõtmist lõpetame turunduskirjade saatmise. Säilitame nõusoleku andmeid selle tagasivõtmiseni ning ulatuses, mis on vajalik nõusoleku või selle tagasivõtmise tõendamiseks. Kirju saadetakse salongi e-posti kaudu. Nõusoleku saab tasuta igal ajal tagasi võtta kirjas oleva lingi kaudu või kirjutades aadressile alessanna.ilusalong@gmail.com. See ei mõjuta broneeringut ega teenusega seotud teateid.\n'
       end,
       '2026-12-24',true,now()
from old_docs;
notify pgrst,'reload schema';
commit;
