-- Allow two public bookings per phone in a rolling five-minute window.
do $migration$
declare
  target regprocedure := 'public.public_book_chain(text,text,text,timestamptz,jsonb,text,uuid,text,text)'::regprocedure;
  body text := pg_get_functiondef(target);
  old_guard text := $old$  -- Анти-спам: не чаще 1 брони с сайта на один телефон за 5 минут.
  if v_phone is not null and v_source = 'public_site' then
    if exists (
      select 1 from public.appointments a
      where a.client_phone = v_phone
        and a.source = 'public_site'
        and a.created_at > now() - interval '5 minutes'
    ) then
      return jsonb_build_object('ok', false, 'error', 'rate_limited',
        'message', 'Слишком много запросов с этого номера. Попробуйте через 5 минут.');
    end if;
  end if;$old$;
  new_guard text := $new$  -- Анти-спам: до 2 броней с сайта на один телефон за 5 минут.
  if v_phone is not null and v_source = 'public_site' then
    -- Serialize concurrent requests for the same phone before checking the window.
    perform pg_advisory_xact_lock(hashtextextended('public_book_chain:' || v_phone, 0));
    if exists (
      select 1 from public.appointments a
      where a.client_phone = v_phone
        and a.source = 'public_site'
        and a.created_at > now() - interval '5 minutes'
      offset 1
    ) then
      return jsonb_build_object('ok', false, 'error', 'rate_limited',
        'message', 'Слишком много запросов с этого номера. Попробуйте через 5 минут.');
    end if;
  end if;$new$;
begin
  if strpos(body, new_guard) > 0 then return; end if;
  if strpos(body, old_guard) = 0 then raise exception 'Unexpected public booking guard'; end if;
  execute replace(body, old_guard, new_guard);
end
$migration$;
