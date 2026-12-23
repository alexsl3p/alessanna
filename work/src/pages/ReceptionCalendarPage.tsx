import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { addDays, addMonths, addWeeks, subDays, startOfWeek, startOfMonth, subMonths, subWeeks } from "date-fns";
import { supabase } from "../lib/supabase";
import { useCalendarDataRealtime } from "../hooks/useSalonRealtime";
import { loadServicesCatalog } from "../lib/loadServicesCatalog";
import { isStaffRowAdmin, isReceptionRow, hasStaffRole, normalizeStaffMember } from "../lib/roles";
import { useTheme } from "../context/ThemeContext";
import { useEffectiveRole } from "../context/EffectiveRoleContext";
import { useAuth } from "../context/AuthContext";
import { ReceptionSidebar } from "../components/reception/ReceptionSidebar";
import { ReceptionWeekGrid } from "../components/reception/ReceptionWeekGrid";
import { ReceptionMonthView } from "../components/reception/ReceptionMonthView";
import { ReceptionBookingPopup } from "../components/reception/ReceptionBookingPopup";
import { ReceptionApptInfoPopup } from "../components/reception/ReceptionApptInfoPopup";
import { ReceptionStaffColorSettings } from "../components/reception/ReceptionStaffColorSettings";
import { AdminDaySchedulePopup } from "../components/reception/AdminDaySchedulePopup";
import type {
  AppointmentRow,
  SalonHolidayRow,
  ServiceRow,
  StaffMember,
  StaffServiceRow,
  StaffTimeOffRow,
  StaffWorkDateRow,
} from "../types/database";

type View = "day" | "week" | "month";

type BookingPopupState = {
  anchorX: number;
  anchorY: number;
  initialStart: Date;
  defaultStaffId: string | null;
  editAppt?: AppointmentRow | null;
};

type InfoPopupState = {
  appt: AppointmentRow;
  anchorX: number;
  anchorY: number;
};

export function ReceptionCalendarPage() {
  const { t, i18n } = useTranslation();
  const { theme } = useTheme();
  const dark = theme === "onyx" || theme === "stone";
  const { canManage } = useEffectiveRole();
  const { staffMember } = useAuth();
  const isReception = hasStaffRole(staffMember, "reception");
  // Reception and managers manage all masters; workers manage their own days.
  const canScheduleAll = canManage || isReception;
  const canScheduleDelete = canScheduleAll || hasStaffRole(staffMember, "worker");
  const [view, setView] = useState<View>("week");

  useEffect(() => {
    const prev = document.title;
    document.title = "Alessanna Reception";
    return () => { document.title = prev; };
  }, []);

  const desktopMode = (() => {
    try { return localStorage.getItem("reception_desktop_mode") === "1"; } catch { return false; }
  })();

  function toggleDesktopMode() {
    try {
      localStorage.setItem("reception_desktop_mode", desktopMode ? "0" : "1");
    } catch { /* */ }
    // Viewport meta is set by the inline script in index.html on page load,
    // so we must reload for the new viewport to take effect (same as Chrome's "Request desktop site").
    window.location.reload();
  }
  const [cursor, setCursor] = useState(() => new Date());
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [appointments, setAppointments] = useState<AppointmentRow[]>([]);
  const [services, setServices] = useState<ServiceRow[]>([]);
  const [timeOff, setTimeOff] = useState<StaffTimeOffRow[]>([]);
  const [workDates, setWorkDates] = useState<StaffWorkDateRow[]>([]);
  const [staffServiceLinks, setStaffServiceLinks] = useState<StaffServiceRow[]>([]);
  const [holidays, setHolidays] = useState<SalonHolidayRow[]>([]);
  const [clientBirthdays, setClientBirthdays] = useState<{ birthday: string }[]>([]);
  const [visibleStaffIds, setVisibleStaffIds] = useState<Set<string>>(new Set());
  const [popup, setPopup] = useState<BookingPopupState | null>(null);
  const [infoPopup, setInfoPopup] = useState<InfoPopupState | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [dayPopup, setDayPopup] = useState<{ day: Date; x: number; y: number } | null>(null);
  // Wide = desktop (≥768px) OR landscape orientation on mobile
  const [isWide, setIsWide] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth >= 768 || window.matchMedia("(orientation: landscape)").matches;
  });
  const [showSidebar, setShowSidebar] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth >= 768 || window.matchMedia("(orientation: landscape)").matches;
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const update = () => {
      const wide = window.innerWidth >= 768 || window.matchMedia("(orientation: landscape)").matches;
      setIsWide(wide);
      // Auto-open when entering wide layout, auto-close drawer when going narrow
      setShowSidebar(wide ? true : false);
    };
    window.addEventListener("resize", update);
    const mq = window.matchMedia("(orientation: landscape)");
    mq.addEventListener("change", update);
    return () => {
      window.removeEventListener("resize", update);
      mq.removeEventListener("change", update);
    };
  }, []);

  const load = useCallback(async () => {
    // PostgREST caps an unbounded SELECT at 1000 rows. Once the salon has more
    // bookings than that, newly saved appointments disappear from the calendar.
    // Fetch the displayed period (with one day of padding for time zones).
    const periodStart = view === "month" ? startOfMonth(cursor) : startOfWeek(cursor, { weekStartsOn: 1 });
    const periodEnd = view === "month" ? startOfMonth(addMonths(cursor, 1)) : addDays(periodStart, 7);
    const [st, to, ap, svCatalog, ss, wd, hol, cl] = await Promise.all([
      supabase.from("staff").select("*").eq("is_active", true).order("name"),
      supabase.from("staff_time_off").select("*"),
      supabase.from("appointments").select("*")
        .neq("status", "cancelled")
        .gte("start_time", subDays(periodStart, 1).toISOString())
        .lt("start_time", addDays(periodEnd, 1).toISOString())
        .order("start_time"),
      loadServicesCatalog({ activeOnly: true }),
      supabase.from("staff_services").select("*"),
      supabase.from("staff_work_dates").select("*"),
      supabase.from("salon_holidays").select("*"),
      supabase.from("clients").select("id, name, last_name, birthday").not("birthday", "is", null),
    ]);

    if (st.data) {
      const masters = (st.data as Record<string, unknown>[])
        .filter((row) => !isStaffRowAdmin(row) && !isReceptionRow(row))
        .map((r) => normalizeStaffMember(r as StaffMember));
      // Public marketing visibility must not prevent an active master from
      // being assigned a working day by reception or a manager.
      setStaff(masters);
      setVisibleStaffIds((prev) => {
        if (prev.size > 0) return prev;
        return new Set(masters.map((m) => m.id));
      });
    }
    if (to.data) setTimeOff(to.data as StaffTimeOffRow[]);
    if (wd.data) setWorkDates(wd.data as StaffWorkDateRow[]);
    if (ap.data) setAppointments(ap.data as AppointmentRow[]);
    if (ss.data) setStaffServiceLinks(ss.data as StaffServiceRow[]);
    if (hol.data) setHolidays(hol.data as SalonHolidayRow[]);
    if (cl.data) setClientBirthdays(cl.data as { id: string; name: string; last_name: string | null; birthday: string }[]);
    setServices(svCatalog);
    setLoading(false);
  }, [cursor, view]);

  useEffect(() => { void load(); }, [load]);
  useCalendarDataRealtime(load);

  // Periodic refresh every 60s as fallback when realtime misses an event
  useEffect(() => {
    const id = setInterval(() => { void load(); }, 60_000);
    return () => clearInterval(id);
  }, [load]);

  const birthdayMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of clientBirthdays as { name: string; last_name: string | null; birthday: string }[]) {
      if (!c.birthday) continue;
      const names = map.get(c.birthday) ?? [];
      names.push([c.name, c.last_name].filter(Boolean).join(" "));
      map.set(c.birthday, names);
    }
    return map;
  }, [clientBirthdays]);

  const weekStart = useMemo(() => startOfWeek(cursor, { weekStartsOn: 1 }), [cursor]);
  const days = useMemo(() => {
    if (view === "day") return [cursor];
    return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  }, [view, cursor, weekStart]);

  function handleToggleStaff(id: string) {
    setVisibleStaffIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleSlotClick(start: Date, anchorX: number, anchorY: number) {
    setPopup({ anchorX, anchorY, initialStart: start, defaultStaffId: null });
  }

  function handleApptClick(appt: AppointmentRow, x: number, y: number) {
    setInfoPopup({ appt, anchorX: x, anchorY: y });
  }

  function openEditFromInfo(appt: AppointmentRow, anchorX: number, anchorY: number) {
    setInfoPopup(null);
    setPopup({
      anchorX,
      anchorY,
      initialStart: new Date(appt.start_time),
      defaultStaffId: appt.staff_id,
      editAppt: appt,
    });
  }

  async function handleApptResize(appt: AppointmentRow, newStart: Date, newEnd: Date) {
    setAppointments((prev) =>
      prev.map((a) =>
        a.id === appt.id
          ? { ...a, start_time: newStart.toISOString(), end_time: newEnd.toISOString() }
          : a,
      ),
    );
    const { error } = await supabase
      .from("appointments")
      .update({ start_time: newStart.toISOString(), end_time: newEnd.toISOString() })
      .eq("id", appt.id);
    if (error) void load();
  }

  function handleDayHeaderClick(day: Date, x: number, y: number) {
    setPopup(null);
    setDayPopup({ day, x, y });
  }

  function handleDayClick(day: Date) {
    setCursor(day);
    setView("day");
  }

  function navPeriod(dir: 1 | -1) {
    if (view === "day") setCursor((d) => (dir === 1 ? addDays(d, 1) : subDays(d, 1)));
    else if (view === "week") setCursor((d) => (dir === 1 ? addWeeks(d, 1) : subWeeks(d, 1)));
    else setCursor((d) => (dir === 1 ? addMonths(d, 1) : subMonths(d, 1)));
  }

  const swipeStartX = useRef<number | null>(null);
  const swipeStartY = useRef<number | null>(null);
  // null = undecided, "h" = locked horizontal, "v" = locked vertical
  const swipeAxis = useRef<"h" | "v" | null>(null);

  function handleTouchStart(e: React.TouchEvent) {
    // Ignore swipe navigation when the user has pinch-zoomed in
    if ((window.visualViewport?.scale ?? 1) > 1.05) return;
    swipeStartX.current = e.touches[0].clientX;
    swipeStartY.current = e.touches[0].clientY;
    swipeAxis.current = null;
  }
  function handleTouchMove(e: React.TouchEvent) {
    if (swipeAxis.current !== null) return; // axis already locked
    if (swipeStartX.current === null || swipeStartY.current === null) return;
    const dx = Math.abs(e.touches[0].clientX - swipeStartX.current);
    const dy = Math.abs(e.touches[0].clientY - swipeStartY.current);
    // Lock axis as soon as one direction reaches 8px and clearly leads
    if (dx > 8 || dy > 8) {
      swipeAxis.current = dx > dy ? "h" : "v";
    }
  }
  function handleTouchEnd(e: React.TouchEvent) {
    const axis = swipeAxis.current;
    const startX = swipeStartX.current;
    swipeStartX.current = null;
    swipeStartY.current = null;
    swipeAxis.current = null;
    if (axis !== "h" || startX === null) return;
    const dx = startX - e.changedTouches[0].clientX;
    if (Math.abs(dx) > 50) navPeriod(dx > 0 ? 1 : -1);
  }

  const uiLocale = i18n.language === "et" ? "et-EE" : "ru-RU";
  const periodLabel = view === "day"
    ? cursor.toLocaleString(uiLocale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
    : cursor.toLocaleString(uiLocale, { month: "long", year: "numeric" });

  const navHover = dark ? "hover:bg-white/5" : "hover:bg-surface";
  const navText = "text-muted";
  const useGold = theme !== "white";
  const accentActive = useGold ? "bg-gold/15 text-gold" : "bg-[#e8f0fe] text-[#1a73e8]";
  const todayBtnCls = useGold
    ? "border-gold/40 text-gold hover:bg-gold/10"
    : "border-line/15 text-fg hover:bg-surface";

  if (loading) {
    return (
      <div className="flex h-[100dvh] items-center justify-center bg-canvas text-muted">
        {t("common.loading")}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-canvas text-fg">
      {/* Top navigation */}
      <div className="flex shrink-0 items-center gap-1 border-b border-line/15 bg-canvas px-2 py-2">
        {/* Sidebar toggle — all screen sizes */}
        <button
          onClick={() => setShowSidebar((s) => !s)}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${navText} ${navHover}`}
          aria-label={t("common.menu")}
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>


        {/* Today */}
        <button
          onClick={() => setCursor(new Date())}
          className={`shrink-0 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${todayBtnCls}`}
        >
          {t("calendar.today")}
        </button>

        {/* View switcher — hidden on portrait mobile (use sidebar); visible on landscape/desktop */}
        <div className={`${isWide ? "flex" : "hidden"} items-center rounded-lg border border-line/15 p-0.5`}>
          {(["day", "week", "month"] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={[
                "rounded-md px-3 py-1 text-sm font-medium transition-colors",
                view === v ? accentActive : `text-muted ${navHover}`,
              ].join(" ")}
            >
              {v === "day" ? t("calendar.day") : v === "week" ? t("calendar.week") : t("calendar.month")}
            </button>
          ))}
        </div>

        {/* Prev / period label / Next — centered */}
        <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
          <button
            onClick={() => navPeriod(-1)}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${navText} ${navHover}`}
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <span className="min-w-0 truncate text-center text-base font-normal capitalize text-fg sm:text-lg">
            {periodLabel}
          </span>
          <button
            onClick={() => navPeriod(1)}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${navText} ${navHover}`}
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>

        {/* Settings gear + dropdown menu */}
        <div className="relative shrink-0">
          <button
            onClick={() => setShowSettingsMenu((v) => !v)}
            className={`flex h-9 w-9 items-center justify-center rounded-full ${navText} ${navHover}`}
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
              <path d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 00.12-.61l-1.92-3.32a.49.49 0 00-.59-.22l-2.39.96a7.01 7.01 0 00-1.62-.94l-.36-2.54a.484.484 0 00-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 00-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 00-.11.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
            </svg>
          </button>
          {showSettingsMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowSettingsMenu(false)} />
              <div className="absolute right-0 top-full z-50 mt-1 w-56 overflow-hidden rounded-xl border border-line/15 bg-panel shadow-xl">
                <button
                  onClick={(event) => {
                    handleDayHeaderClick(cursor, event.clientX, event.clientY);
                    setShowSettingsMenu(false);
                  }}
                  className={`flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-fg transition-colors ${navHover}`}
                >
                  {t("reception.editWorkSchedule", { defaultValue: "Рабочий график" })}
                </button>
                <button
                  onClick={() => { if (canManage) { setShowSettings(true); setShowSettingsMenu(false); } }}
                  disabled={!canManage}
                  className={`flex w-full items-center gap-3 px-4 py-3 text-left text-sm transition-colors ${canManage ? `text-fg ${navHover}` : "cursor-not-allowed text-muted/40"}`}
                >
                  <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-muted" fill="currentColor">
                    <path fillRule="evenodd" d="M4 2a2 2 0 00-2 2v11a3 3 0 106 0V4a2 2 0 00-2-2H4zm1 14a1 1 0 100-2 1 1 0 000 2zm5-1.757l4.9-4.9a2 2 0 000-2.828L13.485 5.1a2 2 0 00-2.828 0L10 5.757v8.486zM16 18H9.071l6-6H16a2 2 0 012 2v2a2 2 0 01-2 2z" clipRule="evenodd"/>
                  </svg>
                  {t("reception.colorSettings")}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Main layout */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Sidebar: inline (relative) on wide; drawer (absolute) on narrow mobile */}
        <div
          className={
            isWide
              ? showSidebar ? "relative flex flex-col" : "hidden"
              : showSidebar ? "absolute inset-y-0 left-0 z-40 flex flex-col" : "hidden"
          }
        >
          <ReceptionSidebar
            cursor={cursor}
            onDateSelect={(date) => { setCursor(date); setView("week"); if (!isWide) setShowSidebar(false); }}
            staff={staff}
            visibleStaffIds={visibleStaffIds}
            onToggleStaff={handleToggleStaff}
            holidays={holidays.map((h) => h.holiday_date)}
            view={view}
            onViewChange={setView}
            dark={dark}
            desktopMode={desktopMode}
            onToggleDesktopMode={toggleDesktopMode}
            birthdayMap={birthdayMap}
          />
        </div>

        {/* Backdrop — closes drawer when tapping outside on narrow mobile */}
        {showSidebar && !isWide && (
          <div
            className="absolute inset-0 z-30 bg-black/30"
            onClick={() => setShowSidebar(false)}
          />
        )}

        {/* Calendar area — floating card on all screen sizes */}
        <div
          className="flex min-h-0 flex-1 p-1.5 pr-2 pb-2 md:p-2 md:pr-4 md:pb-3"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-line/15">
            {view === "month" ? (
              <ReceptionMonthView
                cursor={cursor}
                staff={staff}
                workDates={workDates}
                holidays={holidays.map((h) => h.holiday_date)}
                visibleStaffIds={visibleStaffIds}
                onDayClick={handleDayClick}
                dark={dark}
                birthdayMap={birthdayMap}
              />
            ) : (
              <ReceptionWeekGrid
                days={days}
                staff={staff}
                appointments={appointments}
                services={services}
                timeOff={timeOff}
                workDates={workDates}
                holidays={holidays.map((h) => h.holiday_date)}
                visibleStaffIds={visibleStaffIds}
                onSlotClick={handleSlotClick}
                onApptClick={handleApptClick}
                onApptResize={handleApptResize}
                onDayHeaderClick={handleDayHeaderClick}
                dark={dark}
                birthdayMap={birthdayMap}
              />
            )}
          </div>
        </div>
      </div>

      {infoPopup && (
        <ReceptionApptInfoPopup
          appt={infoPopup.appt}
          anchorX={infoPopup.anchorX}
          anchorY={infoPopup.anchorY}
          staff={staff}
          services={services}
          canManage={canManage}
          onClose={() => setInfoPopup(null)}
          onEdit={() => openEditFromInfo(infoPopup.appt, infoPopup.anchorX, infoPopup.anchorY)}
          onSaved={() => { setInfoPopup(null); void load(); }}
        />
      )}

      {popup && (
        <ReceptionBookingPopup
          anchorX={popup.anchorX}
          anchorY={popup.anchorY}
          initialStart={popup.initialStart}
          defaultStaffId={popup.defaultStaffId}
          staff={staff}
          services={services}
          links={staffServiceLinks}
          workDates={workDates}
          editAppt={popup.editAppt ?? null}
          onSave={(start, staffId) => {
            setPopup(null);
            setVisibleStaffIds((prev) => new Set(prev).add(staffId));
            setCursor(start);
            if (view === "month") setView("day");
            else if (cursor.getTime() === start.getTime()) void load();
          }}
          onClose={() => setPopup(null)}
        />
      )}

      {dayPopup && (
        <AdminDaySchedulePopup
          day={dayPopup.day}
          anchorX={dayPopup.x}
          anchorY={dayPopup.y}
          allStaff={staff}
          workDates={workDates}
          holidays={holidays.map((h) => h.holiday_date)}
          canManageAll={canScheduleAll}
          canDelete={canScheduleDelete}
          canManageHolidays={canManage}
          selfStaffId={staffMember?.id ?? null}
          onClose={() => setDayPopup(null)}
          onSaved={() => { void load(); }}
        />
      )}

      {showSettings && (
        <ReceptionStaffColorSettings
          staff={staff}
          onClose={() => setShowSettings(false)}
          onSaved={() => { void load(); }}
        />
      )}
    </div>
  );
}
