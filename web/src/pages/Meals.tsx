import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import AdminTabs from '../components/AdminTabs';
import ExportLangSelect from '../components/ExportLangSelect';
import MonthNav from '../components/MonthNav';
import StatusBanner from '../components/StatusBanner';
import { useExportLang } from '../components/useExportLang';
import {
  Button,
  Card,
  ConfirmAction,
  EmptyState,
  IconButton,
  LoadingRegion,
  Page,
  PageHeading,
  SectionHeading,
  Select,
  fieldClass,
  fieldSkin,
} from '../components/ui';
import { downloadWorkbook } from '../lib/excelFile';
import { formatDate } from '../lib/formatDate';
import { createMealSaveQueue, type MealCountError } from '../lib/mealSaveQueue';
import {
  MAX_MEAL_COUNT,
  MAX_MEAL_NAME,
  MEAL_LABELS,
  buildMealSheet,
  clampCount,
  cleanMealName,
  israelMonth,
  mealErrorKey,
  mealFileName,
  mealRows,
  mealSheetTitle,
  monthStart,
  type MealCountRow,
  type MealExportRow,
  type MealRosterRow,
  type MealRow,
} from '../lib/meals';
import { supabase } from '../lib/supabase';
import { useSiteScope } from '../lib/useSiteScope';

const byName = (a: MealRow, b: MealRow) => a.name.localeCompare(b.name);

/**
 * Meal vouchers (0044): one site's roster with a count per person for a month.
 * Managers are pinned to their site, admins pick any (disabled sites included,
 * ADR-0008). Counts save on their own, debounced; RLS and 0044's guards are the
 * real control.
 */
export default function Meals() {
  const { t, i18n } = useTranslation();
  const { appUser } = useAuth();
  const isAdmin = appUser?.role === 'admin';
  const { sites, siteId, setSiteId, canSwitch, sitesLoaded } = useSiteScope();
  const siteName = sites.find((s) => s.id === siteId)?.name ?? '';

  /** The current Israel month; moves on when the app comes back to the front. */
  const [maxMonth, setMaxMonth] = useState(israelMonth);
  const [month, setMonth] = useState(maxMonth);
  const [rows, setRows] = useState<MealRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  /** An i18n key: the last name or export action that didn't take. */
  const [banner, setBanner] = useState<string | null>(null);
  /** A count whose latest write was refused (the save queue decides). */
  const [countError, setCountError] = useState<MealCountError | null>(null);
  const [editing, setEditing] = useState(false);
  /** Edit mode: names typed per row, saved by their Save button or by Done. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingNames, setSavingNames] = useState(false);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);
  const [exporting, setExporting] = useState<'month' | 'all' | null>(null);
  const [nothingToExport, setNothingToExport] = useState(false);
  const [exportLang, setExportLang] = useExportLang();

  /* Refs: the flush and the queue's results run from effect cleanups and
     visibility events, where render state is already stale. */
  const view = useRef({ siteId, month, maxMonth });
  const rowsRef = useRef(rows);
  /** Every roster name seen, so a count error can name its person after the view moved on. */
  const names = useRef(new Map<string, string>());
  const [queue] = useState(() =>
    createMealSaveQueue(
      (w) => supabase.from('meal_counts').upsert({ roster_id: w.rosterId, month: w.month, count: w.count }, { onConflict: 'roster_id,month' }),
      (r) => {
        // A refused write shows the last confirmed count again (if still on screen).
        if (!r.ok && monthStart(view.current.month) === r.month) {
          setRows((rs) => rs.map((row) => (row.id === r.rosterId ? { ...row, count: r.count } : row)));
        }
        setCountError(queue.firstError());
      },
    ),
  );
  const flushAll = useCallback(() => queue.flushAll(), [queue]);

  useEffect(() => {
    rowsRef.current = rows;
    for (const r of rows) names.current.set(r.id, r.name);
  }, [rows]);

  // A phone switching apps never unmounts the screen: write on the way out;
  // on the way back, read again (another device may have changed counts) and,
  // if the month turned meanwhile, follow it from the month that was current.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void flushAll();
        return;
      }
      const now = israelMonth();
      if (now !== view.current.maxMonth) {
        if (view.current.month === view.current.maxMonth) setMonth(now);
        setMaxMonth(now);
      }
      setReload((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [flushAll]);

  useEffect(() => {
    view.current = { siteId, month, maxMonth };
  }, [siteId, month, maxMonth]);

  useEffect(() => {
    if (!siteId) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    setNothingToExport(false);

    void (async () => {
      // Writes still queued or landing first, or a quick back-and-forth (or a resume) reads the old value.
      await flushAll();
      const m = monthStart(month);
      const [roster, counts] = await Promise.all([
        supabase.from('meal_roster').select('id, name, deleted_at').eq('site_id', siteId),
        supabase
          .from('meal_counts')
          .select('roster_id, count, meal_roster!inner(site_id)')
          .eq('meal_roster.site_id', siteId)
          .eq('month', m),
      ]);
      if (cancelled) return;
      if (roster.error || counts.error) {
        setLoadFailed(true);
        setLoading(false);
        return;
      }
      const countRows = (counts.data ?? []) as MealCountRow[];
      const rosterRows = (roster.data ?? []) as MealRosterRow[];
      for (const c of countRows) queue.confirm(c.roster_id, m, c.count);
      // This roster's settled counts now show the database value: their old errors are stale.
      queue.clearMonth(m, rosterRows.map((r) => r.id));
      setCountError(queue.firstError());
      setRows(mealRows(rosterRows, countRows));
      setLoading(false);
    })();

    // Leaving this site/month (or the screen): nothing typed is dropped.
    return () => {
      cancelled = true;
      void flushAll();
    };
  }, [siteId, month, reload, flushAll, queue]);

  function setCount(row: MealRow, value: number) {
    const count = clampCount(value);
    if (count === row.count) return;
    setBanner(null);
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, count } : r)));
    queue.set(row.id, monthStart(month), count);
    setCountError(queue.firstError());
  }

  async function addName(e: FormEvent) {
    e.preventDefault();
    const name = cleanMealName(newName);
    if (!name || !siteId) {
      setBanner('meals.invalidName');
      return;
    }
    const site = siteId;
    setAdding(true);
    setBanner(null);
    const { data, error } = await supabase
      .from('meal_roster')
      .insert({ site_id: site, name })
      .select('id, name, deleted_at')
      .single();
    setAdding(false);
    if (error || !data) {
      setBanner(mealErrorKey(error?.code, 'name'));
      return;
    }
    setNewName('');
    if (view.current.siteId !== site) return;
    const added = data as MealRosterRow;
    setRows((rs) => [...rs, { id: added.id, name: added.name, count: 0, deleted: false }].sort(byName));
  }

  async function rename(row: MealRow, raw: string): Promise<boolean> {
    const name = cleanMealName(raw);
    if (!name) {
      setBanner('meals.invalidName');
      return false;
    }
    if (name === row.name) return true;
    setBanner(null);
    const { error } = await supabase.from('meal_roster').update({ name }).eq('id', row.id);
    if (error) {
      setBanner(mealErrorKey(error.code, 'name'));
      return false;
    }
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, name } : r)).sort(byName));
    return true;
  }

  function toggleEditing() {
    if (!editing) {
      setDrafts({});
      setEditing(true);
      return;
    }
    void finishEditing();
  }

  /** Done: save every name typed but not saved; stay in edit mode if one is refused (the banner says why). */
  async function finishEditing() {
    setSavingNames(true);
    try {
      for (const row of rowsRef.current) {
        const draft = drafts[row.id];
        if (row.deleted || draft === undefined || cleanMealName(draft) === row.name) continue;
        if (!(await rename(row, draft))) return;
      }
      setDrafts({});
      setEditing(false);
    } finally {
      setSavingNames(false);
    }
  }

  async function remove(row: MealRow) {
    setBanner(null);
    const { error } = await supabase
      .from('meal_roster')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', row.id);
    if (error) {
      setBanner(mealErrorKey(error.code, 'name'));
      return;
    }
    // A name with vouchers this month stays on screen (and in the file) as deleted.
    setRows((rs) => rs.flatMap((r) => (r.id !== row.id ? [r] : r.count > 0 ? [{ ...r, deleted: true }] : [])));
  }

  async function download(rowsOut: MealExportRow[], site: string | null, withSite: boolean) {
    if (!rowsOut.some((r) => r.count > 0)) {
      setNothingToExport(true);
      return;
    }
    // buildMealSheet merges same-name rows (a deleted name and its re-added twin).
    const sheet = buildMealSheet(rowsOut, mealSheetTitle(site, month, exportLang), exportLang, withSite);
    await downloadWorkbook(sheet, MEAL_LABELS[exportLang].sheet, mealFileName(site, month), exportLang);
  }

  async function exportFile(scope: 'month' | 'all') {
    setExporting(scope);
    setNothingToExport(false);
    try {
      // The file must hold what is on screen: a refused write stops it (the banner says why).
      if (!(await flushAll())) return;
      if (scope === 'month') {
        // After the flush: the rows as they stand now, not as this click saw them.
        await download(rowsRef.current, siteName, false);
        return;
      }
      const { data, error } = await supabase
        .from('meal_counts')
        .select('count, meal_roster!inner(name, site_id, sites(name))')
        .eq('month', monthStart(month))
        .gt('count', 0);
      if (error) throw error;
      type AllRow = { count: number; meal_roster: { name: string; sites: { name: string } | null } };
      const all = ((data ?? []) as unknown as AllRow[])
        .map((r) => ({ site: r.meal_roster.sites?.name ?? '', name: r.meal_roster.name, count: r.count }))
        .sort((a, b) => a.site.localeCompare(b.site) || a.name.localeCompare(b.name));
      await download(all, null, true);
    } catch {
      setBanner('common.error');
    } finally {
      setExporting(null);
    }
  }

  const total = rows.reduce((sum, r) => sum + r.count, 0);
  const monthLabel = formatDate(new Date(`${month}-01T12:00:00`), i18n.language, { month: 'long', year: 'numeric' });
  const countBanner = countError
    ? t(mealErrorKey(countError.code, 'count'), { name: names.current.get(countError.rosterId) ?? '' })
    : null;

  return (
    <Page width="form">
      {isAdmin && <AdminTabs active="meals" />}

      <PageHeading
        lead={t('meals.subtitle')}
        action={
          canSwitch && sites.length > 0 ? (
            <Select
              aria-label={t('dashboard.site')}
              value={siteId ?? ''}
              onChange={(e) => setSiteId(e.target.value)}
              disabled={exporting !== null}
              className="w-full sm:w-auto"
            >
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      >
        {t('meals.title')}
      </PageHeading>

      <MonthNav
        month={month}
        max={maxMonth}
        disabled={exporting !== null}
        onChange={(m) => setMonth(m > maxMonth ? maxMonth : m)}
      />

      {banner && (
        <StatusBanner tone="error" live>
          {t(banner)}
        </StatusBanner>
      )}
      {countBanner && (
        <StatusBanner tone="error" live>
          {countBanner}
        </StatusBanner>
      )}

      {!sitesLoaded ? (
        <LoadingRegion label={t('common.loading')} rows={4} />
      ) : !siteId ? (
        <EmptyState
          icon="utensils"
          title={t('meals.noSite')}
          body={t('meals.noSiteBody')}
          action={
            <Button variant="secondary" icon="sync" onClick={() => window.location.reload()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : loading ? (
        <LoadingRegion label={t('common.loading')} rows={4} />
      ) : loadFailed ? (
        <StatusBanner tone="error" live>
          <p>{t('common.error')}</p>
          <Button variant="secondary" icon="sync" className="mt-3" onClick={() => setReload((n) => n + 1)}>
            {t('common.retry')}
          </Button>
        </StatusBanner>
      ) : rows.length === 0 ? (
        <EmptyState icon="utensils" title={t('meals.emptyRoster')} />
      ) : (
        <Card padding={false}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
            <p className="text-base font-semibold tabular-nums text-ink-900" aria-live="polite">
              {t('meals.total', { count: total })}
            </p>
            <Button variant="ghost" icon={editing ? 'check' : 'pencil'} busy={savingNames} onClick={toggleEditing}>
              {editing ? t('meals.doneEditing') : t('meals.editNames')}
            </Button>
          </div>
          <ul className="divide-y divide-line">
            {rows.map((row) =>
              editing && !row.deleted ? (
                <EditRow
                  key={row.id}
                  row={row}
                  draft={drafts[row.id] ?? row.name}
                  onDraft={(name) => setDrafts((d) => ({ ...d, [row.id]: name }))}
                  onRename={rename}
                  onDelete={remove}
                />
              ) : (
                <li key={row.id} className="flex items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className={`break-words font-medium ${row.deleted ? 'text-ink-600 line-through' : 'text-ink-900'}`}>
                      {row.name}
                    </p>
                    {row.deleted && <p className="text-sm text-ink-600">{t('meals.deletedHint')}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <IconButton
                      icon="minus"
                      variant="secondary"
                      label={t('meals.decrease', { name: row.name })}
                      disabled={row.count <= 0 || exporting !== null}
                      onClick={() => setCount(row, row.count - 1)}
                    />
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={3}
                      value={row.count}
                      disabled={exporting !== null}
                      aria-label={t('meals.countLabel', { name: row.name })}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => setCount(row, Number(e.target.value.replace(/\D/g, '')))}
                      className={`h-control w-14 shrink-0 ${fieldSkin} px-1 text-center text-base font-semibold tabular-nums`}
                    />
                    <IconButton
                      icon="plus"
                      variant="secondary"
                      label={t('meals.increase', { name: row.name })}
                      disabled={row.count >= MAX_MEAL_COUNT || exporting !== null}
                      onClick={() => setCount(row, row.count + 1)}
                    />
                  </div>
                </li>
              ),
            )}
          </ul>
        </Card>
      )}

      {siteId && !loadFailed && (
        <form onSubmit={addName} className="flex gap-2">
          <input
            value={newName}
            onChange={(e) => setNewName(cleanMealName(e.target.value, { typing: true }))}
            maxLength={MAX_MEAL_NAME}
            placeholder={t('meals.addPlaceholder')}
            aria-label={t('meals.addPlaceholder')}
            autoComplete="off"
            disabled={loading}
            className={`${fieldClass} min-w-0 flex-1`}
          />
          {/* Not during a load: an insert landing then would be overwritten by the older roster. */}
          <Button type="submit" icon="plus" busy={adding} disabled={loading || !newName.trim()}>
            {t('meals.add')}
          </Button>
        </form>
      )}

      <Card>
        <SectionHeading>{t('meals.exportTitle')}</SectionHeading>
        <div className="flex flex-wrap gap-2">
          <ExportLangSelect value={exportLang} onChange={setExportLang} />
          <Button
            variant="secondary"
            icon="download"
            busy={exporting === 'month'}
            disabled={exporting !== null || loading || loadFailed || !siteId}
            onClick={() => void exportFile('month')}
          >
            {t('meals.downloadMonth', { month: monthLabel })}
          </Button>
          {isAdmin && (
            <Button
              variant="secondary"
              icon="download"
              busy={exporting === 'all'}
              disabled={exporting !== null}
              onClick={() => void exportFile('all')}
            >
              {t('meals.downloadAllSites')}
            </Button>
          )}
        </div>
        {nothingToExport && (
          <div className="mt-3">
            <StatusBanner tone="info" live>
              {t('meals.nothingToExport')}
            </StatusBanner>
          </div>
        )}
      </Card>
    </Page>
  );
}

/** Edit mode for one live name: rename in place, or delete behind a confirmation. */
function EditRow({
  row,
  draft: name,
  onDraft: setName,
  onRename,
  onDelete,
}: {
  row: MealRow;
  /** The name as typed (the parent keeps it, so Done can save it). */
  draft: string;
  onDraft: (name: string) => void;
  onRename: (row: MealRow, name: string) => Promise<boolean>;
  onDelete: (row: MealRow) => void;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const changed = cleanMealName(name) !== row.name;

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    await onRename(row, name);
    setSaving(false);
  }

  return (
    <li className="space-y-2 px-4 py-3">
      <form onSubmit={save} className="flex gap-2">
        <input
          value={name}
          onChange={(e) => setName(cleanMealName(e.target.value, { typing: true }))}
          maxLength={MAX_MEAL_NAME}
          aria-label={t('meals.rename')}
          autoComplete="off"
          className={`${fieldClass} min-w-0 flex-1`}
        />
        <Button type="submit" variant="secondary" icon="check" busy={saving} disabled={!changed || !name.trim()}>
          {t('meals.save')}
        </Button>
      </form>
      <ConfirmAction
        trigger={t('meals.delete')}
        question={t('meals.deleteConfirm', { name: row.name })}
        confirmLabel={t('meals.delete')}
        onConfirm={() => onDelete(row)}
      />
    </li>
  );
}
