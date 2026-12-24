(function () {
  "use strict";
  var lang = new URLSearchParams(location.search).get("lang") || "et";
  var strings = {
    ru: ["Отказаться от поздравлений, новостей и предложений по e-mail. Сервисные уведомления о записи сохранятся.", "Отписаться", "Вы отписались от рассылки.", "Не удалось отписаться. Напишите на alessanna.ilusalong@gmail.com."],
    et: ["Loobu e-posti teel saadetavatest õnnitlustest, uudistest ja pakkumistest. Broneeringuga seotud teated säilivad.", "Loobu kirjadest", "Oled turunduskirjadest loobunud.", "Loobumine ei õnnestunud. Kirjuta alessanna.ilusalong@gmail.com."],
    en: ["Unsubscribe from email greetings, news and offers. Booking notifications will continue.", "Unsubscribe", "You have unsubscribed.", "Could not unsubscribe. Email alessanna.ilusalong@gmail.com."]
  };
  if (!Object.hasOwn(strings, lang)) lang = "et";
  document.documentElement.lang = lang;
  var t = strings[lang];
  var btn = document.getElementById("unsubscribe");
  var status = document.getElementById("status");
  var token = location.hash.slice(1);
  document.getElementById("description").textContent = t[0];
  btn.textContent = t[1];
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
    btn.disabled = true; status.textContent = t[3]; return;
  }
  btn.addEventListener("click", async function () {
    btn.disabled = true;
    try {
      var cfg = window.SUPABASE_CONFIG;
      var response = await fetch(cfg.url.replace(/\/+$/, "") + "/rest/v1/rpc/marketing_email_unsubscribe", {
        method: "POST",
        headers: {"content-type": "application/json", "apikey": cfg.anonKey, "authorization": "Bearer " + cfg.anonKey},
        body: JSON.stringify({p_token: token})
      });
      if (!response.ok || await response.json() !== true) throw new Error("unsubscribe");
      status.textContent = t[2];
    } catch (e) { status.textContent = t[3]; btn.disabled = false; }
  });
})();
