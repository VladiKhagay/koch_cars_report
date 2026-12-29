import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { getExportLang, setExportLang } from '../lib/excelFile';
import type { ReportKind } from '../lib/exportReport';
import type { ExportLang } from '../lib/reportConfig';

/** The language of the files this person downloads: Hebrew until they choose otherwise, remembered per user
 * (and, with `report`, per export report). */
export function useExportLang(report?: ReportKind): [ExportLang, (lang: ExportLang) => void] {
  const { appUser } = useAuth();
  const id = appUser?.id;
  const [lang, setLang] = useState<ExportLang>(() => getExportLang(id, report));
  useEffect(() => setLang(getExportLang(id, report)), [id, report]);
  return [
    lang,
    (next) => {
      setLang(next);
      setExportLang(id, next, report);
    },
  ];
}
