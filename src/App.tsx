import { Component, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react'
import type { PointerEvent as ReactPointerEvent, TouchEvent as ReactTouchEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, BriefcaseBusiness, CalendarDays, Check, Clock3, Download, FileText, MapPin, MoreHorizontal, Phone, Plus, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Users, X } from 'lucide-react'
import type { Job, Staff } from './services/types'

type View = 'Staff planner' | 'Dispatch board'
type JobPhoto = { uuid: string; name: string; fileType: string; timestamp: string | null; authorStaffUuid?: string | null; url: string }
type DiaryNote = { note: string; createDate: string; authorStaffUuid?: string | null }
type JobFile = { uuid: string; name: string; timestamp: string | null; authorStaffUuid?: string | null; fileType: string }
type JobCostingRow = { staffUuid: string; staffName: string; minutes: number }
type JobVisit = { id: string; staffUuid: string; staffName: string; startDate: string; endDate: string | null; minutes: number | null }
type SupplierInvoice = { uuid: string; supplier: string | null; amountDue: string | null; netAmount?: string | null; vatAmount?: string | null; invoiceTotal?: string | null; vatStatus?: 'included' | 'exclusive' | 'unknown'; invoiceNumber: string | null; timestamp: string | null; name: string }
type PendingScheduleChange = { original: Job; updated: Job }
type AllServiceM8Job = Job & { jobDate: string | null; lastVisitedDate: string | null }
type TimesheetStaffSummary = { staffUuid: string; staffName: string; shifts: number; workedMinutes: number; breakMinutes: number; dailyMinutes: Record<string, number> }
type PayrollWeekInput = { collegeAttended: boolean; holidayHours: number; baseDeductionHours: number }
type BankHoliday = { date: string; title: string }
type Customer = { uuid: string; name: string; phone: string; address?: string; postcode?: string }
type PersonalCalendarEvent = { id: string; title: string; start: string; end: string; calendarDate: string; endCalendarDate: string; startMinute: number; endMinute: number; allDay: boolean }
const baseDate = new Date()
const dateAt = (offset: number) => { const d = new Date(baseDate); d.setDate(d.getDate() + offset); return d }
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
const firstMondayPreviousMonth = () => { const now = new Date(); const firstDay = new Date(now.getFullYear(), now.getMonth() - 1, 1); firstDay.setDate(firstDay.getDate() + ((8 - firstDay.getDay()) % 7)); return dayKey(firstDay) }
const formatHours = (value: number) => `${Math.floor(value / 60)}h${value % 60 ? ` ${String(value % 60).padStart(2, '0')}m` : ''}`
const addDateKeyDays = (value: string, days: number) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''; const [year, month, day] = value.split('-').map(Number); const date = new Date(Date.UTC(year, month - 1, day + days)); return Number.isNaN(date.getTime()) ? '' : `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,'0')}-${String(date.getUTCDate()).padStart(2,'0')}` }
const loadPayrollPreference = <T,>(key: string, fallback: T): T => { try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback } catch { return fallback } }
const offsetForDay = (value: string) => {
  const [year, month, day] = value.split('-').map(Number)
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate())) / 86400000)
}
const fmtDay = (d: Date, opts: Intl.DateTimeFormatOptions) => Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat('en-GB', opts).format(d) : 'Date unavailable'
const fmtTimestamp = (value: string) => { const date = new Date(value.replace(' ', 'T')); return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-GB') }
let allJobPhotoPreviewQueue: Promise<unknown> = Promise.resolve()
const queueAllJobPhotoPreview = <T,>(load: () => Promise<T>) => {
  const next = allJobPhotoPreviewQueue.then(load, load)
  allJobPhotoPreviewQueue = next.then(() => undefined, () => undefined)
  return next
}
const isHealthSafetyPdf = (file: JobFile) => {
  const isPdf = /\.pdf(?:$|[?#])/i.test(file.name) || /(?:^|[./+ -])pdf(?:$|[./+ -])/i.test(file.fileType) || /application\/pdf/i.test(file.fileType)
  return isPdf && /risk\s*assessment|method statement|health and safety|permit|asbestos/i.test(file.name)
}
const fmtJobListDate = (value: string | null | undefined) => {
  if (!value) return 'Not recorded'
  const date = new Date(`${value.slice(0, 10)}T12:00:00`)
  return Number.isNaN(date.getTime()) ? value : fmtDay(date, { day: 'numeric', month: 'short', year: 'numeric' })
}
const assignedStaff = (job: Job) => job.staffIds ?? (job.staffId ? [job.staffId] : [])
const dispatchStatusColor = (status: string, fallback: string) => {
  const normalized = status.trim().toLowerCase()
  if (normalized === 'quote') return '#fff0bd'
  if (normalized === 'completed') return '#dcefe0'
  if (normalized === 'work order') return '#dceef7'
  if (normalized === 'unsuccessful' || normalized === 'unsuccesful') return '#f7dddd'
  return fallback
}
const isFireAlarmJob = (description: string) => /fire\s+alarm\s+test(?:ing)?/i.test(description)
const isEmergencyLightingJob = (description: string) => /\b(?:em\s+(?:lighting|light)|emergency\s+(?:lighting|light))\s+test\b/i.test(description)
const jobPictogramClass = (description: string) => isFireAlarmJob(description) ? 'fire-alarm-job' : isEmergencyLightingJob(description) ? 'emergency-lighting-job' : ''
const minutes = (time: string) => { const [h,m] = time.split(':').map(Number); return h*60+m }
const timeLabel = (m: number) => `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`
const formatDispatchChange = (job: Job, staff: Staff[]) => {
  const end = minutes(job.start) + job.duration
  const endLabel = `${timeLabel(end % 1440)}${end >= 1440 ? ' next day' : ''}`
  const staffLabel = assignedStaff(job).map(id => staff.find(person => person.id === id)?.name || 'Staff member').join(', ') || 'Unallocated'
  return `${fmtDay(new Date(`${job.date}T12:00:00`), { weekday: 'short', day: 'numeric', month: 'short' })} · ${job.start}–${endLabel} (${job.duration} min) · ${staffLabel}`
}
const hourSlots = Array.from({ length: 10 }, (_, i) => 7*60 + i*60)
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (bytes: Uint8Array) => { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0 }
const makeZip = async (entries: { name: string; blob: Blob }[]) => {
  const encoder = new TextEncoder(), locals: Uint8Array[] = [], centrals: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name), data = new Uint8Array(await entry.blob.arrayBuffer()), crc = crc32(data)
    const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true); local.set(name, 30)
    locals.push(local, data)
    const central = new Uint8Array(46 + name.length), cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); central.set(name, 46)
    centrals.push(central); offset += local.length + data.length
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0), end = new Uint8Array(22), view = new DataView(end.buffer)
  view.setUint32(0, 0x06054b50, true); view.setUint16(8, entries.length, true); view.setUint16(10, entries.length, true); view.setUint32(12, centralSize, true); view.setUint32(16, offset, true)
  return new Blob([...locals, ...centrals, end], { type: 'application/zip' })
}
const saveBlob = (blob: Blob, filename: string) => { const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000) }
const safeFilename = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'attachment'
const extensionForType = (fileType: string, mimeType: string) => {
  const normalized = String(fileType || '').trim().toLowerCase()
  if (/^\.[a-z0-9]{1,8}$/.test(normalized)) return normalized
  if (/^[a-z0-9]{1,8}$/.test(normalized)) return `.${normalized}`
  const mime = (normalized.includes('/') ? normalized : mimeType).split(';')[0].trim().toLowerCase()
  const known: Record<string, string> = { 'image/jpeg':'.jpg','image/png':'.png','image/gif':'.gif','image/webp':'.webp','image/heic':'.heic','image/heif':'.heif','image/tiff':'.tiff','image/bmp':'.bmp','application/pdf':'.pdf','text/plain':'.txt','text/csv':'.csv','application/zip':'.zip','application/msword':'.doc','application/vnd.openxmlformats-officedocument.wordprocessingml.document':'.docx','application/vnd.ms-excel':'.xls','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'.xlsx','application/vnd.ms-powerpoint':'.ppt','application/vnd.openxmlformats-officedocument.presentationml.presentation':'.pptx' }
  return known[mime] || '.bin'
}
const ensureFileExtension = (name: string, fileType: string, mimeType: string) => {
  const filename = safeFilename(name)
  if (/\.[a-z0-9]{1,8}$/i.test(filename)) return filename
  return `${filename}${extensionForType(fileType, mimeType)}`
}

function SchedulerApp() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [staff, setStaff] = useState<Staff[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [customersLoading, setCustomersLoading] = useState(false)
  const [liveWritesEnabled, setLiveWritesEnabled] = useState(false)
  const [savingBooking, setSavingBooking] = useState(false)
  const [pendingScheduleChange, setPendingScheduleChange] = useState<PendingScheduleChange | null>(null)
  const [scheduleChangeError, setScheduleChangeError] = useState('')
  const [scheduleRefresh, setScheduleRefresh] = useState(0)
  const [view, setView] = useState<View>('Dispatch board')
  const [page, setPage] = useState<'schedule'|'jobs'|'timesheets'>('schedule')
  const [offset, setOffset] = useState(0)
  const dateToolbarRef = useRef<HTMLDivElement>(null)
  const [compactDateVisible, setCompactDateVisible] = useState(false)
  const [selected, setSelected] = useState<Job | null>(null)
  const [jobDetailTab, setJobDetailTab] = useState<'details'|'costings'|'hs'>('details')
  const [upcomingBookingsExpanded, setUpcomingBookingsExpanded] = useState(false)
  const [liveUpcomingBookings, setLiveUpcomingBookings] = useState<Job[]>([])
  const [liveUpcomingBookingsStatus, setLiveUpcomingBookingsStatus] = useState<'idle'|'loading'|'loaded'|'error'>('idle')
  const [diaryNotes, setDiaryNotes] = useState<DiaryNote[]>([])
  const [diaryNotesNextCursor, setDiaryNotesNextCursor] = useState<string | null>(null)
  const [diaryNoteStatus, setDiaryNoteStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  const [diaryNoteError, setDiaryNoteError] = useState('')
  const [diaryNotesExpanded, setDiaryNotesExpanded] = useState(false)
  const [diaryNotesVisibleCount, setDiaryNotesVisibleCount] = useState(0)
  const [diaryNotesMoreLoading, setDiaryNotesMoreLoading] = useState(false)
  const [jobPhotos, setJobPhotos] = useState<JobPhoto[]>([])
  const [jobPhotosExpanded, setJobPhotosExpanded] = useState(false)
  const [jobFiles, setJobFiles] = useState<JobFile[]>([])
  const [jobFilesExpanded, setJobFilesExpanded] = useState(false)
  const [jobFilesStatus, setJobFilesStatus] = useState<'idle'|'loading'|'loaded'|'error'>('idle')
  const [downloading, setDownloading] = useState<'photos'|'files'|null>(null)
  const [jobPhotosStatus, setJobPhotosStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  const [viewingPhoto, setViewingPhoto] = useState<JobPhoto | null>(null)
  const [editorJob, setEditorJob] = useState<Job | null>(null)
  const [connection, setConnection] = useState<'disconnected' | 'live'>('disconnected')
  const [connectionMessage, setConnectionMessage] = useState('')
  const [connectionCode, setConnectionCode] = useState('')
  const [personalCalendarCode, setPersonalCalendarCode] = useState('')
  const [personalCalendarRefresh, setPersonalCalendarRefresh] = useState(0)
  const [personalCalendarEvents, setPersonalCalendarEvents] = useState<PersonalCalendarEvent[]>([])
  const [personalCalendarStatus, setPersonalCalendarStatus] = useState<'disconnected'|'loading'|'connected'|'error'>('disconnected')
  const [personalCalendarMessage, setPersonalCalendarMessage] = useState('')
  const [query, setQuery] = useState('')
  const [allJobs, setAllJobs] = useState<AllServiceM8Job[]>([])
  const [allJobsStatus, setAllJobsStatus] = useState<'idle'|'loading'|'loaded'|'error'>('idle')
  const [allJobsError, setAllJobsError] = useState('')
  const [allJobsRefresh, setAllJobsRefresh] = useState(0)
  const [allJobsQuery, setAllJobsQuery] = useState('')
  const [allJobsStatusFilter, setAllJobsStatusFilter] = useState('all')
  const [allJobsVisitFilter, setAllJobsVisitFilter] = useState<'all'|'visited'|'not-visited'>('all')
  const [allJobsSort, setAllJobsSort] = useState<'created'|'visited'|'number'>('created')
  const [allJobsNextCursor, setAllJobsNextCursor] = useState<string | null>(null)
  const [allJobsHasMore, setAllJobsHasMore] = useState(false)
  const [allJobsMoreLoading, setAllJobsMoreLoading] = useState(false)
  const [allJobsMoreError, setAllJobsMoreError] = useState('')
  const [allJobsVisitsStatus, setAllJobsVisitsStatus] = useState<'idle'|'loading'|'loaded'|'error'>('idle')
  const [payrollWeekStart, setPayrollWeekStart] = useState(firstMondayPreviousMonth)
  const [payrollWeekCount, setPayrollWeekCount] = useState<4|5>(4)
  const [timesheetVisibleStaffIds, setTimesheetVisibleStaffIds] = useState<string[]|null>(() => loadPayrollPreference<string[]|null>('alectrifix-timesheet-visible-staff-v1', null))
  const [payrollWeekInputs, setPayrollWeekInputs] = useState<Record<string,PayrollWeekInput>>(() => loadPayrollPreference('alectrifix-payroll-week-inputs-v1', {}))
  const [payrollMonthDeductions, setPayrollMonthDeductions] = useState<Record<string,number>>(() => loadPayrollPreference('alectrifix-payroll-month-deductions-v1', {}))
  const [bankHolidayRates, setBankHolidayRates] = useState<Record<string,string>>(() => loadPayrollPreference('alectrifix-payroll-bank-holiday-rates-v1', {}))
  const [bankHolidays, setBankHolidays] = useState<BankHoliday[]>([])
  const [bankHolidaysStatus, setBankHolidaysStatus] = useState<'idle'|'loading'|'loaded'|'error'>('idle')
  const [timesheetStatus, setTimesheetStatus] = useState<'idle'|'loading'|'loaded'|'error'>('idle')
  const [timesheetError, setTimesheetError] = useState('')
  const [timesheetRows, setTimesheetRows] = useState<TimesheetStaffSummary[]>([])
  const [timesheetRefresh, setTimesheetRefresh] = useState(0)
  const allJobsSentinelRef = useRef<HTMLDivElement>(null)
  const allJobsMoreLoadingRef = useRef(false)
  const allJobsVisitDatesRef = useRef<Record<string, string>>({})
  useEffect(() => { setUpcomingBookingsExpanded(false); setJobDetailTab('details') }, [selected?.id])
  useEffect(() => { try { localStorage.removeItem('alectrifix-scheduler-demo-jobs-v1') } catch { /* Storage can be unavailable in private browsing. */ } }, [])
  const days = useMemo(() => {
    const start = dateAt(offset)
    return [start]
  }, [offset])
  const today = new Date()
  const monthStart = dayKey(new Date(today.getFullYear(), today.getMonth(), 1))
  const monthEnd = dayKey(new Date(today.getFullYear(), today.getMonth() + 1, 0))
  const payrollWeekEnd = payrollWeekStart ? addDateKeyDays(payrollWeekStart, payrollWeekCount * 7 - 1) : ''
  const timesheetQueryFrom = payrollWeekStart && payrollWeekStart < monthStart ? payrollWeekStart : monthStart
  const timesheetQueryTo = payrollWeekEnd && payrollWeekEnd > monthEnd ? payrollWeekEnd : monthEnd
  const payrollStartIsMonday = Boolean(payrollWeekStart) && new Date(`${payrollWeekStart}T12:00:00`).getDay() === 1
  const visibleTimesheetRows = timesheetRows.filter(person => timesheetVisibleStaffIds ? timesheetVisibleStaffIds.includes(person.staffUuid) : !/\balistair\b|\bmichael\b|\bmike\b/i.test(person.staffName))
  const bankHolidayByDate = new Map(bankHolidays.map(holiday => [holiday.date, holiday.title]))
  const payrollWeekDates = Array.from({ length: payrollWeekCount }, (_, index) => addDateKeyDays(payrollWeekStart, index * 7))
  const payrollWeekSummary = (person: TimesheetStaffSummary, weekStart: string) => {
    const input = payrollWeekInputs[`${person.staffUuid}:${weekStart}`] || { collegeAttended: false, holidayHours: 0, baseDeductionHours: 0 }
    const dates = Array.from({ length: 7 }, (_, index) => addDateKeyDays(weekStart, index))
    const weekdays = dates.slice(0, 5).filter(date => !bankHolidayByDate.has(date))
    const weekdayMinutes = weekdays.reduce((sum, date) => sum + (person.dailyMinutes?.[date] || 0), 0)
    const weekendMinutes = dates.slice(5).filter(date => !bankHolidayByDate.has(date)).reduce((sum, date) => sum + (person.dailyMinutes?.[date] || 0), 0)
    const bankHolidayDates = dates.filter(date => bankHolidayByDate.has(date))
    const bankHolidayCreditMinutes = bankHolidayDates.filter(date => { const weekday = new Date(`${date}T12:00:00`).getDay(); return weekday >= 1 && weekday <= 5 }).length * 450
    const bankHolidayWorked = bankHolidayDates.map(date => ({ date, title: bankHolidayByDate.get(date)!, minutes: person.dailyMinutes?.[date] || 0 })).filter(item => item.minutes > 0)
    const baseMinutes = Math.max(0, 2250 - Math.round(Math.max(0, Math.min(37.5, Number(input.baseDeductionHours) || 0)) * 60))
    const holidayMinutes = Math.round(Math.max(0, Math.min(37.5, Number(input.holidayHours) || 0)) * 60)
    const collegeMinutes = input.collegeAttended ? 450 : 0
    const weekdayThreshold = Math.max(0, baseMinutes - holidayMinutes - collegeMinutes - bankHolidayCreditMinutes)
    const weekdayOvertime = Math.max(0, weekdayMinutes - weekdayThreshold)
    return { input, dates, weekdayMinutes, weekendMinutes, bankHolidayDates, bankHolidayCreditMinutes, bankHolidayWorked, baseMinutes, weekdayThreshold, weekdayOneXMinutes: Math.min(300, weekdayOvertime), weekdayOnePointFiveMinutes: Math.max(0, weekdayOvertime - 300), holidayMinutes, collegeMinutes }
  }
  useEffect(() => {
    const updateCompactDate = () => {
      const toolbar = dateToolbarRef.current
      const header = document.querySelector('.topbar')
      if (page !== 'schedule' || !toolbar || !header) { setCompactDateVisible(false); return }
      setCompactDateVisible(toolbar.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom)
    }
    window.addEventListener('scroll', updateCompactDate, { passive: true })
    window.addEventListener('resize', updateCompactDate)
    requestAnimationFrame(updateCompactDate)
    return () => { window.removeEventListener('scroll', updateCompactDate); window.removeEventListener('resize', updateCompactDate) }
  }, [page])
  useEffect(() => {
    if (connection !== 'live') return
    const from = dayKey(days[0])
    const to = dayKey(days[days.length - 1])
    setConnectionMessage('Loading the selected dates from ServiceM8…')
    fetch(`/api/servicem8/schedule?from=${from}&to=${to}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.error || 'Could not connect to ServiceM8.')
        return body as { staff: Staff[]; jobs: Job[] }
      })
      .then(data => { setStaff(data.staff); setJobs(data.jobs); setConnectionMessage('Connected · read-only ServiceM8 schedule') })
      .catch(error => { setConnectionCode(''); setConnection('disconnected'); setJobs([]); setStaff([]); setConnectionMessage(error.message || 'Could not connect to ServiceM8.') })
  }, [connection, connectionCode, days, scheduleRefresh])
  useEffect(() => {
    if (connection !== 'live' || page !== 'jobs') return
    let current = true
    allJobsMoreLoadingRef.current = false
    allJobsVisitDatesRef.current = {}
    setAllJobs([])
    setAllJobsNextCursor(null)
    setAllJobsHasMore(false)
    setAllJobsMoreLoading(false)
    setAllJobsMoreError('')
    setAllJobsStatus('loading')
    setAllJobsError('')
    setAllJobsVisitsStatus('idle')
    fetch('/api/servicem8/jobs?cursor=latest', { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => {
        const body = await response.json() as { jobs?: AllServiceM8Job[]; nextCursor?: string | null; error?: string }
        if (!response.ok) throw new Error(body.error || 'Could not load ServiceM8 jobs.')
        return body
      })
      .then(body => { if (current) { setAllJobs((body.jobs || []).map(job=>({...job,lastVisitedDate:allJobsVisitDatesRef.current[job.serviceM8JobUuid||job.id]||null}))); setAllJobsNextCursor(body.nextCursor || null); setAllJobsHasMore(Boolean(body.nextCursor)); setAllJobsStatus('loaded') } })
      .catch(error => { if (current) { setAllJobsError(error.message || 'Could not load ServiceM8 jobs.'); setAllJobsStatus('error') } })
    return () => { current = false }
  }, [connection, connectionCode, page, allJobsRefresh])
  useEffect(() => {
    if (connection !== 'live' || page !== 'timesheets') return
    let current = true
    if (!payrollStartIsMonday) {
      setTimesheetStatus('error')
      setTimesheetError('Choose a Monday as the first day of the overtime week.')
      return
    }
    setTimesheetStatus('loading')
    setTimesheetError('')
    fetch(`/api/servicem8/timesheet?from=${timesheetQueryFrom}&to=${timesheetQueryTo}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => { const body = await response.json() as { staff?: TimesheetStaffSummary[]; error?: string }; if (!response.ok) throw new Error(body.error || 'Could not load ServiceM8 timesheets.'); return body })
      .then(body => { if (current) { setTimesheetRows(body.staff || []); setTimesheetStatus('loaded') } })
      .catch(error => { if (current) { setTimesheetError(error.message || 'Could not load ServiceM8 timesheets.'); setTimesheetStatus('error') } })
    return () => { current = false }
  }, [connection, connectionCode, page, payrollStartIsMonday, timesheetQueryFrom, timesheetQueryTo, timesheetRefresh])
  useEffect(() => {
    if (connection !== 'live' || page !== 'timesheets') return
    let current = true
    setBankHolidaysStatus('loading')
    fetch('/api/uk-bank-holidays', { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => { const body = await response.json() as { holidays?: BankHoliday[]; error?: string }; if (!response.ok) throw new Error(body.error || 'Could not load England bank holidays.'); return body })
      .then(body => { if (current) { setBankHolidays(body.holidays || []); setBankHolidaysStatus('loaded') } })
      .catch(() => { if (current) setBankHolidaysStatus('error') })
    return () => { current = false }
  }, [connection, connectionCode, page])
  useEffect(() => {
    if (timesheetVisibleStaffIds !== null || !timesheetRows.length) return
    const visibleIds = timesheetRows.filter(person => !/\balistair\b|\bmichael\b|\bmike\b/i.test(person.staffName)).map(person => person.staffUuid)
    setTimesheetVisibleStaffIds(visibleIds)
    try { localStorage.setItem('alectrifix-timesheet-visible-staff-v1', JSON.stringify(visibleIds)) } catch { /* Browser storage is optional. */ }
  }, [timesheetRows, timesheetVisibleStaffIds])
  useEffect(() => {
    if (connection !== 'live' || page !== 'jobs' || allJobsStatus !== 'loaded') return
    let current = true
    setAllJobsVisitsStatus('loading')
    fetch('/api/servicem8/job-visits', { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => { const body = await response.json() as { lastVisitedDates?: Record<string,string>; error?: string }; if (!response.ok) throw new Error(body.error || 'Could not load visit dates.'); return body })
      .then(body => {
        if (!current) return
        const dates = body.lastVisitedDates || {}
        allJobsVisitDatesRef.current = dates
        setAllJobs(currentJobs=>currentJobs.map(job=>({...job,lastVisitedDate:dates[job.serviceM8JobUuid||job.id]||null})))
        setAllJobsVisitsStatus('loaded')
      })
      .catch(() => { if (current) setAllJobsVisitsStatus('error') })
    return () => { current = false }
  }, [connection, connectionCode, page, allJobsStatus, allJobsRefresh])
  const loadMoreAllJobs = async () => {
    if (!allJobsNextCursor || allJobsMoreLoadingRef.current) return
    const cursor = allJobsNextCursor
    allJobsMoreLoadingRef.current = true
    setAllJobsMoreLoading(true)
    setAllJobsMoreError('')
    try {
      const response = await fetch(`/api/servicem8/jobs?cursor=${encodeURIComponent(cursor)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      const body = await response.json() as { jobs?: AllServiceM8Job[]; nextCursor?: string | null; error?: string }
      if (!response.ok) throw new Error(body.error || 'Could not load more ServiceM8 jobs.')
      const nextJobs = (body.jobs || []).map(job=>({...job,lastVisitedDate:allJobsVisitDatesRef.current[job.serviceM8JobUuid||job.id]||null}))
      setAllJobs(currentJobs=>{const ids=new Set(currentJobs.map(job=>job.serviceM8JobUuid));return [...currentJobs,...nextJobs.filter(job=>!ids.has(job.serviceM8JobUuid))]})
      setAllJobsNextCursor(body.nextCursor || null)
      setAllJobsHasMore(Boolean(body.nextCursor))
    } catch (error) { setAllJobsMoreError(error instanceof Error ? error.message : 'Could not load more ServiceM8 jobs.') }
    finally { allJobsMoreLoadingRef.current = false; setAllJobsMoreLoading(false) }
  }
  useEffect(() => {
    if (view !== 'Dispatch board' || !personalCalendarCode) return
    let current = true
    setPersonalCalendarStatus('loading')
    const from = dayKey(days[0])
    const to = dayKey(days[days.length - 1])
    fetch(`/api/icloud-calendar/events?from=${from}&to=${to}`, { headers: { 'X-Scheduler-Access-Code': personalCalendarCode } })
      .then(async response => { const body = await response.json() as { events?: PersonalCalendarEvent[]; error?: string }; if (!response.ok) throw new Error(body.error || 'Could not load the iCloud calendar.'); return body })
      .then(body => { if (current) { setPersonalCalendarEvents(body.events || []); setPersonalCalendarStatus('connected'); setPersonalCalendarMessage('') } })
      .catch(error => { if (current) { setPersonalCalendarStatus('error'); setPersonalCalendarMessage(error.message || 'Could not load the iCloud calendar.') } })
    return () => { current = false }
  }, [view, personalCalendarCode, personalCalendarRefresh, days])
  useEffect(() => {
    if (connection !== 'live' || !selected?.serviceM8JobUuid) {
      setDiaryNotes([])
      setDiaryNotesNextCursor(null)
      setDiaryNoteStatus('idle')
      setDiaryNoteError('')
      setDiaryNotesExpanded(false)
      setDiaryNotesVisibleCount(0)
      return
    }
    let current = true
    setDiaryNotes([])
    setDiaryNotesNextCursor(null)
    setDiaryNoteStatus('loading')
    setDiaryNoteError('')
    setDiaryNotesExpanded(false)
    setDiaryNotesVisibleCount(0)
    fetch(`/api/servicem8/job-note/${encodeURIComponent(selected.serviceM8JobUuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.error || 'Could not load the latest job diary note.')
        return body as { notes: DiaryNote[] }
      })
      .then(data => { if (current) { setDiaryNotes(data.notes); setDiaryNotesNextCursor(null); setDiaryNoteStatus('loaded') } })
      .catch(error => { if (current) { setDiaryNoteError(error instanceof Error ? error.message : 'Could not load the job diary.'); setDiaryNoteStatus('error') } })
    return () => { current = false }
  }, [connection, connectionCode, selected?.serviceM8JobUuid])
  useEffect(() => {
    if (connection !== 'live' || !selected?.serviceM8JobUuid) {
      setLiveUpcomingBookings([])
      setLiveUpcomingBookingsStatus('idle')
      return
    }
    let current = true
    setLiveUpcomingBookings([])
    setLiveUpcomingBookingsStatus('loading')
    const requestedJobUuid = selected.serviceM8JobUuid
    fetch(`/api/servicem8/job-bookings/${encodeURIComponent(requestedJobUuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => {
        const body = await response.json() as { bookings: { id: string; date: string; start: string; duration: number; staffIds: string[]; activityIds: { uuid: string; staffUuid: string }[] }[]; error?: string }
        if (!response.ok) throw new Error(body.error || 'Could not load upcoming bookings.')
        return body
      })
      .then(body => {
        if (current) {
          setLiveUpcomingBookings(body.bookings.map(booking => ({ ...selected, ...booking, status: 'Confirmed', isUnscheduled: false })))
          const now=new Date(), today=dayKey(now), nowTime=`${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`
          const ordered=[...body.bookings].sort((a,b)=>`${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
          const currentBooking=ordered.find(booking=>`${booking.date} ${booking.start}`>=`${today} ${nowTime}`)||ordered[ordered.length-1]
          if(selected.isUnscheduled&&currentBooking)setSelected(job=>job?.serviceM8JobUuid===requestedJobUuid?{...job,...currentBooking,id:job.id,status:job.status,isUnscheduled:false}:job)
          setLiveUpcomingBookingsStatus('loaded')
        }
      })
      .catch(() => { if (current) setLiveUpcomingBookingsStatus('error') })
    return () => { current = false }
  }, [connection, connectionCode, selected?.id, selected?.serviceM8JobUuid])
  useEffect(() => {
    setJobFilesExpanded(false)
    if (connection !== 'live' || !selected?.serviceM8JobUuid) { setJobFiles([]); setJobFilesStatus('idle'); return }
    let current = true
    setJobFiles([]); setJobFilesStatus('loading')
    fetch(`/api/servicem8/job-files/${encodeURIComponent(selected.serviceM8JobUuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => { const body = await response.json() as { files: JobFile[]; error?: string }; if (!response.ok) throw new Error(body.error || 'Could not load job files.'); return body })
      .then(body => { if (current) { setJobFiles(body.files); setJobFilesStatus('loaded') } })
      .catch(() => { if (current) setJobFilesStatus('error') })
    return () => { current = false }
  }, [connection, connectionCode, selected?.serviceM8JobUuid])
  useEffect(() => {
    setJobPhotosExpanded(false)
    if (connection !== 'live' || !selected?.serviceM8JobUuid) {
      setJobPhotos([])
      setJobPhotosStatus('idle')
      return
    }
    let current = true
    const objectUrls: string[] = []
    setJobPhotos([])
    setJobPhotosStatus('loading')
    const loadPhotos = async () => {
      try {
        const response = await fetch(`/api/servicem8/job-photos/${encodeURIComponent(selected.serviceM8JobUuid!)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
        const body = await response.json() as { photos: Omit<JobPhoto, 'url'>[]; error?: string }
        if (!response.ok) throw new Error(body.error || 'Could not load job photos.')
        const loaded = await Promise.all(body.photos.map(async photo => {
          try {
            const imageResponse = await fetch(`/api/servicem8/job-photo/${encodeURIComponent(selected.serviceM8JobUuid!)}/${encodeURIComponent(photo.uuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
            if (!imageResponse.ok) return null
            const url = URL.createObjectURL(await imageResponse.blob())
            if (!current) { URL.revokeObjectURL(url); return null }
            objectUrls.push(url)
            return { ...photo, url }
          } catch { return null }
        }))
        if (current) { setJobPhotos(loaded.filter((photo): photo is JobPhoto => Boolean(photo))); setJobPhotosStatus('loaded') }
      } catch { if (current) setJobPhotosStatus('error') }
    }
    void loadPhotos()
    return () => { current = false; objectUrls.forEach(URL.revokeObjectURL) }
  }, [connection, connectionCode, selected?.serviceM8JobUuid])
  const downloadBundle = async (kind: 'photos'|'files', selectedEntries?: JobPhoto[] | JobFile[]) => {
    if (!selected?.serviceM8JobUuid || downloading) return
    const entries = selectedEntries || (kind === 'photos' ? jobPhotos : jobFiles)
    if (!entries.length) return
    setDownloading(kind)
    try {
      const fetched = await Promise.all(entries.map(async (item, index) => {
        const response = await fetch(`/api/servicem8/job-${kind === 'photos' ? 'photo' : 'file'}/${encodeURIComponent(selected.serviceM8JobUuid!)}/${encodeURIComponent(item.uuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
        if (!response.ok) throw new Error('A file could not be downloaded.')
        const blob = await response.blob()
        return { name: `${String(index+1).padStart(2,'0')}-${ensureFileExtension(item.name, item.fileType, blob.type)}`, blob }
      }))
      const archive = await makeZip(fetched)
      saveBlob(archive, `${safeFilename(selected.jobNumber || selected.customer)}-${kind}.zip`)
    } catch { setConnectionMessage(`Could not download all job ${kind}. Please try again.`) }
    finally { setDownloading(null) }
  }
  const downloadOneFile = async (file: JobFile) => {
    if (!selected?.serviceM8JobUuid) return
    try {
      const response = await fetch(`/api/servicem8/job-file/${encodeURIComponent(selected.serviceM8JobUuid)}/${encodeURIComponent(file.uuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      if (!response.ok) throw new Error('Could not download this file.')
      const blob = await response.blob()
      saveBlob(blob, ensureFileExtension(file.name, file.fileType, blob.type))
    } catch { setConnectionMessage('Could not download this job file. Please try again.') }
  }

  const revealMoreDiaryNotes = async () => {
    const availableOlder = Math.max(0, diaryNotes.length - 1)
    if (diaryNotesVisibleCount < availableOlder) {
      setDiaryNotesVisibleCount(Math.min(diaryNotesVisibleCount + 10, availableOlder))
      return
    }
    if (!diaryNotesNextCursor || !selected?.serviceM8JobUuid || diaryNotesMoreLoading) return
    setDiaryNotesMoreLoading(true)
    try {
      const response = await fetch(`/api/servicem8/job-note/${encodeURIComponent(selected.serviceM8JobUuid)}?cursor=${encodeURIComponent(diaryNotesNextCursor)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      const body = await response.json() as { notes: DiaryNote[]; nextCursor: string | null; error?: string }
      if (!response.ok) throw new Error(body.error || 'Could not load more diary notes.')
      setDiaryNotes(current => [...current, ...body.notes])
      setDiaryNotesNextCursor(body.nextCursor)
      setDiaryNotesVisibleCount(count => count + 10)
    } catch { setConnectionMessage('Could not load more job diary notes. Please try again.') }
    finally { setDiaryNotesMoreLoading(false) }
  }
  const setPayrollWeekInput = (staffUuid: string, weekStart: string, change: Partial<PayrollWeekInput>) => {
    const key = `${staffUuid}:${weekStart}`
    setPayrollWeekInputs(current => {
      const next = { ...current, [key]: { ...(current[key] || { collegeAttended: false, holidayHours: 0, baseDeductionHours: 0 }), ...change } }
      try { localStorage.setItem('alectrifix-payroll-week-inputs-v1', JSON.stringify(next)) } catch { /* Browser storage is optional. */ }
      return next
    })
  }
  const setPayrollMonthDeduction = (staffUuid: string, hours: number) => {
    setPayrollMonthDeductions(current => {
      const next = { ...current, [staffUuid]: Math.max(0, Math.min(300, Number(hours) || 0)) }
      try { localStorage.setItem('alectrifix-payroll-month-deductions-v1', JSON.stringify(next)) } catch { /* Browser storage is optional. */ }
      return next
    })
  }
  const setBankHolidayRate = (staffUuid: string, date: string, rate: string) => {
    const key = `${staffUuid}:${date}`
    setBankHolidayRates(current => {
      const next = { ...current, [key]: rate }
      try { localStorage.setItem('alectrifix-payroll-bank-holiday-rates-v1', JSON.stringify(next)) } catch { /* Browser storage is optional. */ }
      return next
    })
  }
  const toggleTimesheetStaff = (staffUuid: string) => {
    const current = timesheetVisibleStaffIds ?? timesheetRows.filter(person => !/\balistair\b|\bmichael\b|\bmike\b/i.test(person.staffName)).map(person => person.staffUuid)
    const next = current.includes(staffUuid) ? current.filter(id => id !== staffUuid) : [...current, staffUuid]
    setTimesheetVisibleStaffIds(next)
    try { localStorage.setItem('alectrifix-timesheet-visible-staff-v1', JSON.stringify(next)) } catch { /* Browser storage is optional. */ }
  }
  const showAllTimesheetStaff = (show: boolean) => {
    const next = show ? timesheetRows.map(person => person.staffUuid) : []
    setTimesheetVisibleStaffIds(next)
    try { localStorage.setItem('alectrifix-timesheet-visible-staff-v1', JSON.stringify(next)) } catch { /* Browser storage is optional. */ }
  }
  const updatePayrollWeekCount = (count: 4|5) => setPayrollWeekCount(count)
  const payrollWeekDateLabel = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  const monthElapsedDates = Array.from({ length: Math.max(0, Math.round((Date.parse(`${(dayKey(today) < monthEnd ? dayKey(today) : monthEnd)}T00:00:00Z`) - Date.parse(`${monthStart}T00:00:00Z`)) / 86400000) + 1) }, (_, index) => addDateKeyDays(monthStart, index))
  const monthDates = Array.from({ length: new Date(`${monthEnd}T12:00:00`).getDate() }, (_, index) => addDateKeyDays(monthStart, index))
  const monthStandardMinutes = monthDates.filter(date => { const weekday = new Date(`${date}T12:00:00`).getDay(); return weekday >= 1 && weekday <= 5 }).length * 450
  const monthExpectedDates = monthElapsedDates.filter(date => { const weekday = new Date(`${date}T12:00:00`).getDay(); return weekday >= 1 && weekday <= 5 && !bankHolidayByDate.has(date) })
  const dateLabel = fmtDay(days[0], { weekday:'long', day:'numeric', month:'long', year:'numeric' })
  const filteredJobs = jobs.filter(j => `${j.title} ${j.customer} ${j.id}`.toLowerCase().includes(query.toLowerCase()))
  const allJobStatuses = [...new Set(allJobs.map(job => String(job.status || 'Other')))].sort((a, b) => a.localeCompare(b))
  const visibleAllJobs = useMemo(() => {
    const search = allJobsQuery.trim().toLowerCase()
    return allJobs.filter(job => {
      if (allJobsStatusFilter !== 'all' && job.status !== allJobsStatusFilter) return false
      if (allJobsVisitFilter === 'visited' && !job.lastVisitedDate) return false
      if (allJobsVisitFilter === 'not-visited' && job.lastVisitedDate) return false
      return !search || `${job.jobNumber} ${job.customer} ${job.title} ${job.address} ${job.postcode} ${job.status}`.toLowerCase().includes(search)
    }).sort((a, b) => {
      const byNumber = (a.jobNumber || '').localeCompare(b.jobNumber || '', 'en-GB', { numeric: true, sensitivity: 'base' })
      if (allJobsSort === 'number') return byNumber
      if (allJobsSort === 'visited') {
        if (!a.lastVisitedDate) return b.lastVisitedDate ? 1 : byNumber
        if (!b.lastVisitedDate) return -1
        return b.lastVisitedDate.localeCompare(a.lastVisitedDate) || byNumber
      }
      return -byNumber
    })
  }, [allJobs, allJobsQuery, allJobsSort, allJobsStatusFilter, allJobsVisitFilter])
  useEffect(() => {
    const sentinel = allJobsSentinelRef.current
    const searchingAllJobs=Boolean(allJobsQuery.trim())||allJobsStatusFilter!=='all'||(allJobsVisitFilter!=='all'&&allJobsVisitsStatus==='loaded')
    if (page !== 'jobs' || allJobsStatus !== 'loaded' || !allJobsHasMore || (!visibleAllJobs.length&&!searchingAllJobs) || !sentinel) return
    const observer = new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))void loadMoreAllJobs()},{rootMargin:'500px 0px'})
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [page, allJobsStatus, allJobsHasMore, allJobsNextCursor, allJobs.length, visibleAllJobs.length, allJobsQuery, allJobsStatusFilter, allJobsVisitFilter, allJobsVisitsStatus, connectionCode])
  const upcomingBookings = selected ? liveUpcomingBookings.filter(job => `${job.date} ${job.start}` > `${selected.date} ${selected.start || '00:00'}`).sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`)) : []
  const shift = (step: number) => setOffset(n => n + step)
  const connectServiceM8 = async () => {
    try {
      const response = await fetch('/api/servicem8/config')
      const result = await response.json() as { configured: boolean; writesEnabled?: boolean }
      if (!result.configured) { setConnectionMessage('ServiceM8 is not configured on the app server yet. Add its API key and scheduler access code in the server’s private environment, then try again. Keep both values private.'); return }
      const accessCode = window.prompt('Enter the scheduler access code configured for this app.')
      if (!accessCode) return
      setConnectionCode(accessCode)
      setLiveWritesEnabled(Boolean(result.writesEnabled))
      setJobs([])
      setStaff([])
      setConnectionMessage('Connecting to ServiceM8…')
      setConnection('live')
      setOffset(0)
    } catch { setConnectionMessage('The local ServiceM8 backend is unavailable. Restart the app and try again.') }
  }
  const connectPersonalCalendar = async () => {
    try {
      const response = await fetch('/api/icloud-calendar/config')
      const result = await response.json() as { configured: boolean }
      if (!result.configured) { setPersonalCalendarStatus('error'); setPersonalCalendarMessage('Add the iCalendar feed link and access code to .env.local, then restart the app.'); return }
      const code = window.prompt('Enter the personal calendar access code set in .env.local')
      if (!code) return
      setPersonalCalendarCode(code)
      setPersonalCalendarRefresh(value => value + 1)
      setPersonalCalendarStatus('loading')
      setPersonalCalendarEvents([])
      setPersonalCalendarMessage('')
    } catch { setPersonalCalendarStatus('error'); setPersonalCalendarMessage('The local calendar connection is unavailable. Restart the app and try again.') }
  }
  const disconnectPersonalCalendar = () => {
    setPersonalCalendarCode('')
    setPersonalCalendarEvents([])
    setPersonalCalendarStatus('disconnected')
    setPersonalCalendarMessage('')
  }
  const disconnectServiceM8 = () => {
    setPage('schedule')
    setConnectionCode('')
    setConnection('disconnected')
    setLiveWritesEnabled(false)
    setCustomers([])
    setJobs([])
    setStaff([])
    setAllJobs([])
    setAllJobsStatus('idle')
    setAllJobsError('')
    setSelected(null)
    setEditorJob(null)
    setConnectionMessage('Disconnected from ServiceM8. Connect to load the schedule.')
  }
  const createJob = () => {
    if (connection !== 'live') return
    if (!customers.length && !customersLoading) {
      setCustomersLoading(true)
      fetch('/api/servicem8/customers', { headers: { 'X-Scheduler-Access-Code': connectionCode } })
        .then(async response => { const body = await response.json() as { customers: Customer[]; error?: string }; if (!response.ok) throw new Error(body.error || 'Could not load ServiceM8 customers.'); setCustomers(body.customers) })
        .catch(error => setConnectionMessage(error.message || 'Could not load ServiceM8 customers.'))
        .finally(() => setCustomersLoading(false))
    }
    setEditorJob({ id: '', title: '', customer: '', address: '', postcode: '', date: dayKey(days[0]), start: '09:00', duration: 60, status: 'Unallocated', notes: '', phone: '', color: '#f4e7d4', isUnscheduled: true })
  }
  const createCustomer = async (details: { name: string; address: string; postcode: string }): Promise<{ customer?: Customer; error?: string }> => {
    try {
      const response = await fetch('/api/servicem8/customer', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Scheduler-Access-Code': connectionCode }, body: JSON.stringify(details) })
      const body = await response.json() as { customer?: Customer; error?: string }
      if (!response.ok || !body.customer) return { error: body.error || 'Could not create this ServiceM8 customer.' }
      setCustomers(current => [...current.filter(item => item.uuid !== body.customer!.uuid), body.customer!].sort((a, b) => a.name.localeCompare(b.name)))
      return { customer: body.customer }
    } catch { return { error: 'Could not reach the local ServiceM8 backend. The customer was not confirmed as saved.' } }
  }
  const saveJob = async (job: Job): Promise<string | null> => {
    if (connection !== 'live') return 'Connect to ServiceM8 before saving a booking.'
    if (!liveWritesEnabled) return 'Live saving is still disabled for this ServiceM8 connection.'
    setSavingBooking(true)
    try {
        const response = await fetch('/api/servicem8/booking', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Scheduler-Access-Code': connectionCode }, body: JSON.stringify({ mode: job.serviceM8JobUuid ? 'update' : 'create', jobUuid: job.serviceM8JobUuid, companyUuid: job.companyUuid, title: job.title, notes: job.notes, address: job.address, date: job.date, start: job.start, duration: job.duration, staffIds: assignedStaff(job), scheduleNow: !job.isUnscheduled, activityIds: job.activityIds || [] }) })
        const body = await response.json() as { error?: string; createdJobUuid?: string | null }
        if (!response.ok && body.createdJobUuid) {
          setEditorJob(null); setSelected(null); setScheduleRefresh(value => value + 1)
          setConnectionMessage(`ServiceM8 created job ${body.createdJobUuid}, but one or more staff bookings may not have saved. Check ServiceM8 before trying again.`)
          return null
        }
        if (!response.ok) return body.error || 'Could not save this ServiceM8 booking.'
        setEditorJob(null); setSelected(null); setScheduleRefresh(value => value + 1); setConnectionMessage('Booking saved to ServiceM8. The schedule is refreshing.')
        return null
    } catch { return 'Could not reach the ServiceM8 backend. The booking was not confirmed as saved.' }
    finally { setSavingBooking(false) }
  }
  const confirmScheduleChange = async () => {
    if (!pendingScheduleChange || savingBooking) return
    setScheduleChangeError('')
    const error = await saveJob(pendingScheduleChange.updated)
    if (error) setScheduleChangeError(error)
    else setPendingScheduleChange(null)
  }

  const personalEventsForSelectedDay = personalCalendarEvents.filter(event => event.calendarDate === dayKey(days[0]))
  const personalCalendarDateLabel = fmtDay(days[0], { weekday: 'short', day: 'numeric', month: 'short' })
  const regularJobFiles = jobFiles.filter(file => !isHealthSafetyPdf(file))

  if (connection === 'disconnected') return <div className="app-shell">
    <header className="topbar"><div className="brand"><img className="brand-logo" src="/alectrifix-logo.jpg" alt="Alectrifix Electrical Services"/><span className="brand-divider"/><b>Scheduler</b></div></header>
    <main className="connection-gate"><div className="connection-gate-card"><div className="brand-mark">A</div><h1>Connect to ServiceM8</h1><p>This scheduler uses your live ServiceM8 jobs and staff. Connect to load your schedule and manage bookings.</p>{connectionMessage&&<div className="connection-message" role="status">{connectionMessage}</div>}<button className="primary-btn" onClick={connectServiceM8}><Check size={16}/> Connect ServiceM8</button></div></main>
  </div>

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><img className="brand-logo" src="/alectrifix-logo.jpg" alt="Alectrifix Electrical Services"/><span className="brand-divider"/><b>Scheduler</b></div>
      {page==='schedule'&&compactDateVisible&&<div className="sticky-date-nav" aria-label="Change schedule date"><button className="arrow-btn" onClick={()=>shift(-1)} aria-label="Previous day"><ArrowLeft size={16}/></button><button className="today-btn" onClick={()=>setOffset(0)}>Today</button><button className="arrow-btn" onClick={()=>shift(1)} aria-label="Next day"><ArrowRight size={16}/></button><label className="sticky-date-current"><span>{fmtDay(days[0],{weekday:'short',day:'numeric',month:'short',year:'numeric'})}</span><input type="date" aria-label="Choose schedule date" value={dayKey(days[0])} onChange={event=>{if(event.target.value)setOffset(offsetForDay(event.target.value))}}/></label></div>}
      <div className="top-actions"><span className="connection-pill"><i/> {liveWritesEnabled?'SERVICEM8 · LIVE EDITS':'SERVICEM8 · READ ONLY'}</span><button className="connect-action" onClick={disconnectServiceM8}>Disconnect</button></div>
    </header>
    <nav className="main-page-nav" aria-label="Main pages"><button className={page==='schedule'?'active':''} onClick={()=>setPage('schedule')}><CalendarDays size={16}/>Schedule</button><button className={page==='jobs'?'active':''} onClick={()=>setPage('jobs')}><BriefcaseBusiness size={16}/>All Jobs</button><button className={page==='timesheets'?'active':''} onClick={()=>setPage('timesheets')}><Clock3 size={16}/>Timesheets</button></nav>
    <main className="main-content">
      {page==='schedule' ? <>
      <div className="page-heading"><div><div className="eyebrow">SERVICEM8 <span>/</span> SCHEDULING</div><h1>Schedule</h1><p>Live jobs and staff from ServiceM8.</p></div><button className="primary-btn" onClick={createJob}><Plus size={17}/> New ServiceM8 booking</button></div>
      {connectionMessage&&<div className="connection-message" role="status">{connectionMessage}</div>}
      <section className="scheduler-panel">
        <div className="panel-toolbar">
          <div className="view-switch"><button className={view==='Staff planner'?'active':''} onClick={()=>setView('Staff planner')}><Users size={15}/> Staff planner</button><button className={view==='Dispatch board'?'active':''} onClick={()=>setView('Dispatch board')}><SlidersHorizontal size={15}/> Dispatch board</button></div>
          <div className="toolbar-right"><div className="search-box"><Search size={15}/><input aria-label="Search jobs" placeholder="Search jobs..." value={query} onChange={e=>setQuery(e.target.value)}/><kbd>⌘ K</kbd></div><button className="filter-btn"><SlidersHorizontal size={15}/><span>Filter</span></button></div>
        </div>
        <div className="date-toolbar" ref={dateToolbarRef}><div className="date-nav"><button className="arrow-btn" onClick={()=>shift(-1)} aria-label="Previous day"><ArrowLeft size={17}/></button><button className="today-btn" onClick={()=>setOffset(0)}>Today</button><button className="arrow-btn" onClick={()=>shift(1)} aria-label="Next day"><ArrowRight size={17}/></button><label className="date-picker-label"><span>{dateLabel}</span><input type="date" aria-label="Choose schedule date" value={dayKey(days[0])} onChange={event=>{if(event.target.value)setOffset(offsetForDay(event.target.value))}}/></label></div></div>
        {view==='Staff planner' ? <div className="schedule-grid">
          <div className="grid-head"><div className="staff-head">TEAM <span>({staff.length})</span></div>{days.map(d=><div key={dayKey(d)} className={`day-head ${dayKey(d)===dayKey(baseDate)?'is-today':''}`}><span>{fmtDay(d,{weekday:'short'}).toUpperCase()}</span><strong>{fmtDay(d,{day:'numeric'})}</strong></div>)}</div>
          {staff.map(person=><div className="staff-row" key={person.id}><div className="staff-cell"><div className="staff-avatar" style={{background:person.color}}>{person.initials}</div><div><b>{person.name}</b><span>{person.role}</span></div><button aria-label={`More options for ${person.name}`}><MoreHorizontal size={17}/></button></div>{days.map(d=><div key={dayKey(d)} className="day-cell"><div className="day-cell-jobs">{filteredJobs.filter(j=>assignedStaff(j).includes(person.id)&&j.date===dayKey(d)).map(j=><JobCard key={j.id} job={j} onClick={()=>setSelected(j)}/>)}</div></div>)}</div>)}
        </div> : <div className="dispatch-board"><div className="dispatch-staff-col"><div className="dispatch-head">TEAM</div><div className="dispatch-calendar-person"><div><b>iCloud</b></div><button type="button" onClick={personalCalendarStatus==='connected'?disconnectPersonalCalendar:connectPersonalCalendar}>{personalCalendarStatus==='connected'?'Disconnect':personalCalendarCode?'Refresh':'Connect'}</button></div>{staff.map(p=><div className="dispatch-person" key={p.id} title={p.name} aria-label={`Staff: ${p.name}`}><div className="staff-avatar" style={{background:p.color}}>{p.initials}</div></div>)}</div><div className="dispatch-scroll"><div className="dispatch-timeline">{hourSlots.map(h=><div key={h}>{timeLabel(h)}</div>)}<div>17:00</div></div><div className="dispatch-calendar-lane">{hourSlots.map(h=><i key={h}/>)}{personalCalendarStatus==='loading'&&<span className="calendar-lane-message">Loading iCloud calendar…</span>}{personalCalendarStatus==='error'&&<span className="calendar-lane-message error">{personalCalendarMessage}</span>}{personalCalendarStatus==='disconnected'&&<span className="calendar-lane-message">Connect your personal calendar to see events</span>}{personalCalendarStatus==='connected'&&personalEventsForSelectedDay.length===0&&<span className="calendar-lane-message">No events from this feed on {personalCalendarDateLabel}</span>}{personalEventsForSelectedDay.map(event=>{const startMinute=event.allDay?420:event.startMinute;const endMinute=event.allDay?1020:(event.endCalendarDate>event.calendarDate?1020:event.endMinute);if(event.allDay)return <div className="personal-calendar-event all-day" key={event.id} title={event.title}><b>All day</b><span>{event.title}</span></div>;if(endMinute<=420||startMinute>=1020)return null;const visibleStart=Math.max(420,startMinute),visibleEnd=Math.min(1020,Math.max(visibleStart+15,endMinute));return <div className="personal-calendar-event" key={event.id} style={{left:`${(visibleStart-420)/600*100}%`,width:`${Math.max((visibleEnd-visibleStart)/600*100,3)}%`}} title={event.title}><b>{`${String(Math.floor(event.startMinute/60)).padStart(2,'0')}:${String(event.startMinute%60).padStart(2,'0')}`}</b><span>{event.title}</span></div>})}</div>{staff.map(person=><div className="dispatch-lane" key={person.id} data-staff-id={person.id}>{hourSlots.map(h=><i key={h}/>)}{filteredJobs.filter(j=>assignedStaff(j).includes(person.id)&&j.date===dayKey(days[0])).map(j=><DispatchJob key={`${j.id}-${person.id}`} job={j} sourceStaffId={person.id} editable={liveWritesEnabled} onClick={()=>setSelected(j)} onPropose={change=>{setScheduleChangeError('');setPendingScheduleChange(change)}} />)}</div>)}</div></div>}
      </section>
      <footer className="page-foot"><span><i/> Connected to ServiceM8</span><span>{liveWritesEnabled?'Live editing enabled':'Read only · live changes disabled'}</span></footer>
      </> : page==='jobs' ? <>
      <div className="page-heading"><div><div className="eyebrow">SERVICEM8 <span>/</span> JOBS</div><h1>All Jobs</h1><p>Search and browse your ServiceM8 jobs.</p></div><button className="refresh-jobs-button" onClick={()=>{setAllJobsStatus('idle');setAllJobsRefresh(value=>value+1)}} disabled={allJobsStatus==='loading'}><RefreshCw size={16}/>{allJobsStatus==='loading'?'Refreshing…':'Refresh jobs'}</button></div>
      {connectionMessage&&<div className="connection-message" role="status">{connectionMessage}</div>}
      <section className="all-jobs-panel">
        <div className="all-jobs-toolbar">
          <label className="all-jobs-search"><Search size={17}/><input type="search" aria-label="Search all jobs" placeholder="Search job number, customer, description or address" value={allJobsQuery} onChange={event=>setAllJobsQuery(event.target.value)}/></label>
          <label className="all-jobs-select"><span>Status</span><select aria-label="Filter jobs by status" value={allJobsStatusFilter} onChange={event=>setAllJobsStatusFilter(event.target.value)}><option value="all">All statuses</option>{allJobStatuses.map(status=><option key={status} value={status}>{status}</option>)}</select></label>
          <label className="all-jobs-select"><span>Visit</span><select aria-label="Filter jobs by visit" value={allJobsVisitFilter} onChange={event=>setAllJobsVisitFilter(event.target.value as 'all'|'visited'|'not-visited')}><option value="all">All visits</option><option value="visited">Visited on site</option><option value="not-visited">Not yet visited</option></select></label>
          <label className="all-jobs-select"><span>Sort by</span><select aria-label="Sort jobs" value={allJobsSort} onChange={event=>setAllJobsSort(event.target.value as 'created'|'visited'|'number')}><option value="created">Recently created</option><option value="visited">Recently visited</option><option value="number">Job number</option></select></label>
        </div>
        <p className="all-jobs-sort-hint">Recently created shows higher job numbers first. Job number shows them in ascending order.</p>
        {allJobsStatus==='loading'&&<p className="all-jobs-state">Loading ServiceM8 jobs…</p>}
        {allJobsStatus==='error'&&<div className="all-jobs-state error"><p>{allJobsError}</p><button onClick={()=>setAllJobsRefresh(value=>value+1)}>Try again</button></div>}
        {allJobsStatus==='loaded'&&<>
          <div className="all-jobs-count">Showing {visibleAllJobs.length} of {allJobs.length} loaded jobs{allJobsHasMore?' · More load as you scroll':''}{allJobsSort==='visited'&&allJobsVisitsStatus==='loading'?' · Loading visit dates…':''}</div>
          {allJobsVisitsStatus==='error'&&<p className="all-jobs-progress-note">Visit dates could not be loaded; job search is still available.</p>}
          {visibleAllJobs.length?<div className="all-jobs-list">{visibleAllJobs.map(job=><button className={`all-job-row ${jobPictogramClass(job.title)}`} key={job.serviceM8JobUuid} style={{backgroundColor:dispatchStatusColor(job.status,job.color||'#ffffff')}} onClick={()=>setSelected(job)}>
            {job.serviceM8JobUuid&&<AllJobPhotoPreview jobUuid={job.serviceM8JobUuid} accessCode={connectionCode}/>}
            <div className="all-job-main"><span className={`status-tag ${String(job.status).toLowerCase().replace(/\s+/g,'-')}`}><i/>{job.status}</span><div><strong>{job.customer}</strong><span>{job.title}</span></div></div>
            <div className="all-job-number">{job.jobNumber||'No job number'}</div>
            <div className="all-job-meta"><span>{allJobsVisitsStatus==='loading'?'Checking visit history…':job.lastVisitedDate?`Last visited ${fmtJobListDate(job.lastVisitedDate)}`:'Not yet visited'}</span></div>
            <ArrowRight className="all-job-arrow" size={18}/>
          </button>)}</div>:<p className="all-jobs-state">No jobs match these search and filter options.</p>}
          {allJobsHasMore&&<div className="all-jobs-load-more" ref={allJobsSentinelRef}>{allJobsMoreLoading?<span>Loading more jobs…</span>:allJobsMoreError?<><span>{allJobsMoreError}</span><button onClick={()=>void loadMoreAllJobs()}>Try again</button></>:visibleAllJobs.length?<span>Scroll to load more jobs</span>:<button onClick={()=>void loadMoreAllJobs()}>Load older jobs to continue searching</button>}</div>}
        </>}
      </section>
      <footer className="page-foot"><span><i/> Connected to ServiceM8</span><span>{allJobsStatus==='loaded'?`${allJobs.length}${allJobsHasMore?' jobs loaded so far':' active jobs loaded'}`:'Live ServiceM8 jobs'}</span></footer>
      </> : <>
      <div className="page-heading"><div><div className="eyebrow">SERVICEM8 <span>/</span> PAYROLL HOURS</div><h1>Timesheets &amp; Payroll</h1><p>Review recorded hours and prepare weekly payroll hour lines for Xero.</p></div><button className="refresh-jobs-button" onClick={()=>setTimesheetRefresh(value=>value+1)} disabled={timesheetStatus==='loading'}><RefreshCw size={16}/>{timesheetStatus==='loading'?'Refreshing…':'Refresh hours'}</button></div>
      <section className="timesheet-panel payroll-panel">
        <div className="payroll-period-controls"><label><span>First overtime week starts (Monday)</span><input aria-label="First overtime week starting Monday" type="date" value={payrollWeekStart} onChange={event=>setPayrollWeekStart(event.target.value)}/></label><label><span>Number of overtime weeks</span><select aria-label="Number of overtime weeks" value={payrollWeekCount} onChange={event=>updatePayrollWeekCount(Number(event.target.value) as 4|5)}><option value={4}>4 weeks</option><option value={5}>5 weeks</option></select></label><div className="payroll-period-note"><b>Pay month:</b> {new Date(`${monthStart}T12:00:00`).toLocaleDateString('en-GB',{month:'long',year:'numeric'})}. Standard paid hours are for this calendar month; overtime uses the selected complete Monday–Sunday weeks from the preceding month.</div></div>
        <div className="timesheet-staff-filter"><div className="timesheet-staff-filter-heading"><b>Staff to include</b><div><button type="button" onClick={()=>showAllTimesheetStaff(true)}>Show all</button><button type="button" onClick={()=>showAllTimesheetStaff(false)}>Clear</button></div></div><div className="timesheet-staff-checkboxes">{timesheetRows.map(person=><label key={person.staffUuid}><input type="checkbox" checked={timesheetVisibleStaffIds ? timesheetVisibleStaffIds.includes(person.staffUuid) : !/\balistair\b|\bmichael\b|\bmike\b/i.test(person.staffName)} onChange={()=>toggleTimesheetStaff(person.staffUuid)}/><span>{person.staffName}</span></label>)}</div></div>
        {timesheetStatus==='loading'&&<p className="all-jobs-state">Loading staff clock events…</p>}
        {timesheetStatus==='error'&&<p className="timesheet-error" role="alert">{timesheetError}</p>}
        {bankHolidaysStatus==='loading'&&<p className="payroll-status-note">Loading England bank holidays from GOV.UK…</p>}
        {bankHolidaysStatus==='error'&&<p className="payroll-warning" role="alert">England bank holidays could not be loaded. Payroll calculations may miss bank holiday credits.</p>}
        {!payrollStartIsMonday&&<p className="payroll-warning" role="alert">Choose a Monday to start the overtime weeks.</p>}
        {timesheetStatus==='loaded'&&bankHolidaysStatus==='error'&&<p className="payroll-warning">Payroll totals are hidden until England bank holiday dates load, to avoid using an incomplete calculation.</p>}
        {timesheetStatus==='loaded'&&payrollStartIsMonday&&bankHolidaysStatus==='loaded'&&<>
          {!visibleTimesheetRows.length?<p className="all-jobs-state">Select at least one staff member to show payroll details.</p>:<div className="payroll-employee-list">{visibleTimesheetRows.map(person=>{
            const weekResults=payrollWeekDates.map(weekStart=>({weekStart,...payrollWeekSummary(person,weekStart)}))
            const monthDeductionMinutes=Math.round(Math.max(0,Math.min(300,Number(payrollMonthDeductions[person.staffUuid])||0))*60)
            const normalMinutes=Math.max(0,monthStandardMinutes-monthDeductionMinutes)
            const weekdayOneX=weekResults.reduce((sum,item)=>sum+item.weekdayOneXMinutes,0)
            const weekdayOnePointFive=weekResults.reduce((sum,item)=>sum+item.weekdayOnePointFiveMinutes,0)
            const weekendOnePointFive=weekResults.reduce((sum,item)=>sum+item.weekendMinutes,0)
            const bankHolidayTotals:Record<string,number>={}
            let unansweredBankHoliday=false
            for(const item of weekResults) for(const holiday of item.bankHolidayWorked){const rate=bankHolidayRates[`${person.staffUuid}:${holiday.date}`]||'';if(!rate)unansweredBankHoliday=true;else bankHolidayTotals[rate]=(bankHolidayTotals[rate]||0)+holiday.minutes}
            const monthMinutes=monthElapsedDates.reduce((sum,date)=>sum+(person.dailyMinutes?.[date]||0),0)
            const monthClockedDays=monthExpectedDates.filter(date=>(person.dailyMinutes?.[date]||0)>0).length
            const monthBankHolidays=monthElapsedDates.filter(date=>bankHolidayByDate.has(date)).length
            const monthWorkedBankHolidays=monthElapsedDates.filter(date=>bankHolidayByDate.has(date)&&(person.dailyMinutes?.[date]||0)>0)
            for(const date of monthWorkedBankHolidays){const rate=bankHolidayRates[`${person.staffUuid}:${date}`]||'';if(!rate)unansweredBankHoliday=true;else bankHolidayTotals[rate]=(bankHolidayTotals[rate]||0)+(person.dailyMinutes?.[date]||0)}
            return <article className="payroll-employee-card" key={person.staffUuid}>
              <header className="payroll-employee-heading"><h2>{person.staffName}</h2><span>{person.shifts} recorded shifts · {formatHours(person.workedMinutes)} total in loaded range</span></header>
              <div className="payroll-weeks">{weekResults.map((item,index)=><section className="payroll-week" key={item.weekStart}>
                <div className="payroll-week-heading"><b>Week {index+1}</b><span>{payrollWeekDateLabel(item.weekStart)} – {payrollWeekDateLabel(addDateKeyDays(item.weekStart,6))}</span></div>
                <div className="payroll-week-inputs"><label className="payroll-college-check"><input type="checkbox" checked={item.input.collegeAttended} onChange={event=>setPayrollWeekInput(person.staffUuid,item.weekStart,{collegeAttended:event.target.checked})}/><span>Attended college this week <small>+7.5 normal hours</small></span></label><label><span>Holiday hours</span><input type="number" min="0" max="37.5" step="0.5" value={item.input.holidayHours} onChange={event=>setPayrollWeekInput(person.staffUuid,item.weekStart,{holidayHours:Math.max(0,Math.min(37.5,Number(event.target.value)||0))})}/></label><label><span>Sick/unpaid hours deducted</span><input type="number" min="0" max="37.5" step="0.5" value={item.input.baseDeductionHours} onChange={event=>setPayrollWeekInput(person.staffUuid,item.weekStart,{baseDeductionHours:Math.max(0,Math.min(37.5,Number(event.target.value)||0))})}/></label></div>
                <div className="payroll-week-results"><div><span>37.5h base used for overtime</span><b>{formatHours(item.baseMinutes)}</b></div><div><span>Weekday clocked (excl. bank holidays)</span><b>{formatHours(item.weekdayMinutes)}</b></div><div><span>Bank holiday normal credit</span><b>{formatHours(item.bankHolidayCreditMinutes)}</b></div><div><span>Weekday overtime at 1× (first 5h)</span><b>{formatHours(item.weekdayOneXMinutes)}</b></div><div><span>Weekday overtime at 1.5× (over 5h)</span><b>{formatHours(item.weekdayOnePointFiveMinutes)}</b></div><div><span>Weekend hours at 1.5×</span><b>{formatHours(item.weekendMinutes)}</b></div></div>
                {item.bankHolidayWorked.length>0&&<div className="payroll-bank-holiday-work"><b>Bank holiday work · choose a pay rate</b>{item.bankHolidayWorked.map(holiday=><label className="payroll-bank-rate" key={holiday.date}><span>{payrollWeekDateLabel(holiday.date)} · {holiday.title} · {formatHours(holiday.minutes)}</span><select aria-label={`Pay rate for ${person.staffName} on ${holiday.title}`} value={bankHolidayRates[`${person.staffUuid}:${holiday.date}`]||''} onChange={event=>setBankHolidayRate(person.staffUuid,holiday.date,event.target.value)}><option value="">Choose rate</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="2.5">2.5×</option></select></label>)}</div>}
              </section>)}</div>
              <section className="payroll-xero-lines"><h3>Hours to enter in Xero · {unansweredBankHoliday&&<span className="payroll-required">Choose bank holiday rate(s) above</span>}</h3><div className="payroll-line-grid"><div><span>{new Date(`${monthStart}T12:00:00`).toLocaleDateString('en-GB',{month:'long'})} standard hours</span><b>{formatHours(normalMinutes)}</b></div><div><span>Overtime 1×</span><b>{formatHours(weekdayOneX)}</b></div><div><span>Weekday overtime 1.5×</span><b>{formatHours(weekdayOnePointFive)}</b></div><div><span>Weekend overtime 1.5×</span><b>{formatHours(weekendOnePointFive)}</b></div>{Object.entries(bankHolidayTotals).sort(([a],[b])=>Number(a)-Number(b)).map(([rate,minutes])=><div key={rate}><span>Bank holiday work {rate}×</span><b>{formatHours(minutes)}</b></div>)}</div></section>
              <section className="payroll-month-summary"><div className="payroll-month-heading"><h3>{new Date(`${monthStart}T12:00:00`).toLocaleDateString('en-GB',{month:'long',year:'numeric'})} pay month &amp; attendance</h3><span>Standard hours cover the full month · attendance through today</span></div><div className="payroll-month-lines"><div><span>Standard paid hours this month</span><b>{formatHours(normalMinutes)}</b></div><div><span>Weekdays in month</span><b>{monthStandardMinutes/450}</b></div><label className="payroll-month-deduction"><span>Sick/unpaid hours deducted this month</span><input type="number" min="0" max="300" step="0.5" value={payrollMonthDeductions[person.staffUuid]||0} onChange={event=>setPayrollMonthDeduction(person.staffUuid,Number(event.target.value)||0)}/></label><div><span>Clocked weekdays through today</span><b className={monthClockedDays<monthExpectedDates.length?'payroll-attendance-gap':''}>{monthClockedDays} / {monthExpectedDates.length}</b></div><div><span>Clocked hours this month</span><b>{formatHours(monthMinutes)}</b></div><div><span>Bank holidays accounted for</span><b>{monthBankHolidays}</b></div>{monthWorkedBankHolidays.length>0&&<div className="payroll-month-holiday-work"><span>Clocked on bank holiday</span><b>{monthWorkedBankHolidays.map(date=>`${payrollWeekDateLabel(date)} · ${formatHours(person.dailyMinutes[date])}`).join(', ')}</b></div>}</div>{monthWorkedBankHolidays.length>0&&<div className="payroll-bank-holiday-work"><b>Bank holiday work this month · choose a pay rate</b>{monthWorkedBankHolidays.map(date=><label className="payroll-bank-rate" key={date}><span>{payrollWeekDateLabel(date)} · {bankHolidayByDate.get(date)} · {formatHours(person.dailyMinutes[date]||0)}</span><select aria-label={`Pay rate for ${person.staffName} on ${bankHolidayByDate.get(date)}`} value={bankHolidayRates[`${person.staffUuid}:${date}`]||''} onChange={event=>setBankHolidayRate(person.staffUuid,date,event.target.value)}><option value="">Choose rate</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="2.5">2.5×</option></select></label>)}</div>}{monthClockedDays<monthExpectedDates.length&&<p className="payroll-attendance-note">{monthExpectedDates.length-monthClockedDays} weekday(s) have no clock record. Check for college, holiday, sickness or unpaid leave.</p>}<p className="payroll-attendance-note">Weekday bank holidays are included in standard paid hours. College and holiday inputs above are used for the prior month’s overtime calculation.</p></section>
            </article>
          })}</div>}
          <p className="timesheet-footnote">Pay month standard hours cover each Monday–Friday in the current month, including bank holidays at normal pay, less any sick/unpaid deduction entered. Overtime is calculated separately for the selected complete Monday–Sunday weeks from the preceding month. For each overtime week, college, holiday and weekday bank holiday hours fill the 37.5-hour base; weekday clocked hours above the remaining base produce up to 5 hours at 1×, then 1.5×. Weekend hours are listed at 1.5×. Inputs are saved on this device.</p>
        </>}
      </section>
      <footer className="page-foot"><span><i/> Connected to ServiceM8</span><span>Staff time events · {timesheetQueryFrom} to {timesheetQueryTo}</span></footer>
      </>}
    </main>
    {pendingScheduleChange&&<div className="schedule-confirm-backdrop" onClick={()=>{if(!savingBooking){setPendingScheduleChange(null);setScheduleChangeError('')}}}><section className="schedule-confirm-panel" role="dialog" aria-modal="true" aria-labelledby="schedule-confirm-title" onClick={event=>event.stopPropagation()}><div className="schedule-confirm-heading"><div><span className="eyebrow">DISPATCH BOARD</span><h2 id="schedule-confirm-title">Confirm booking change</h2></div><button className="icon-btn" onClick={()=>{setPendingScheduleChange(null);setScheduleChangeError('')}} aria-label="Cancel booking change" disabled={savingBooking}><X size={19}/></button></div><p className="schedule-confirm-job"><b>{pendingScheduleChange.updated.customer}</b><span>{pendingScheduleChange.updated.title}{pendingScheduleChange.updated.jobNumber&&` · ${pendingScheduleChange.updated.jobNumber}`}</span></p><div className="schedule-confirm-change"><div><label>FROM</label><b>{formatDispatchChange(pendingScheduleChange.original,staff)}</b></div><ArrowRight size={17}/><div><label>TO</label><b>{formatDispatchChange(pendingScheduleChange.updated,staff)}</b></div></div>{scheduleChangeError&&<p className="schedule-confirm-error" role="alert">{scheduleChangeError}</p>}<div className="schedule-confirm-actions"><button className="schedule-cancel-btn" onClick={()=>{setPendingScheduleChange(null);setScheduleChangeError('')}} disabled={savingBooking}>Cancel</button><button className="primary-btn" onClick={()=>void confirmScheduleChange()} disabled={savingBooking}>{savingBooking?'Saving…':'Confirm change'}</button></div></section></div>}
    {selected&&<div className="modal-backdrop" onClick={()=>setSelected(null)}><aside className="detail-panel" onClick={e=>e.stopPropagation()}><div className="detail-top"><span className="eyebrow">JOB DETAILS</span><button className="icon-btn" onClick={()=>setSelected(null)} aria-label="Close details"><X size={19}/></button></div><div className="job-detail-tabs" role="tablist" aria-label="Job information"><button role="tab" aria-selected={jobDetailTab==='details'} className={jobDetailTab==='details'?'active':''} onClick={()=>setJobDetailTab('details')}>Job details</button><button role="tab" aria-selected={jobDetailTab==='costings'} className={jobDetailTab==='costings'?'active':''} onClick={()=>setJobDetailTab('costings')}>Costings</button><button role="tab" aria-selected={jobDetailTab==='hs'} className={jobDetailTab==='hs'?'active':''} onClick={()=>setJobDetailTab('hs')}><ShieldCheck size={14}/> H&amp;S</button></div><div className="detail-tab-content" hidden={jobDetailTab!=='details'}><div className="detail-title"><span className={`status-tag ${selected.status.toLowerCase().replace(' ','-')}`}><i/>{selected.status}</span><h2>{selected.customer}</h2><p>{selected.title}</p>{selected.jobNumber&&<span className="detail-job-number">Job number · {selected.jobNumber}</span>}</div><div className="detail-section"><label>CUSTOMER DETAILS</label><div className="detail-line"><MapPin size={17}/><span>{selected.address}<br/>{selected.postcode}</span></div><div className="detail-line"><Phone size={17}/><span>{selected.phone}</span></div></div><div className="detail-section"><label>THIS BOOKING</label>{selected.isUnscheduled?<div className="detail-line"><CalendarDays size={17}/><span>Not scheduled<br/>Job date · {fmtDay(new Date(`${selected.date}T12:00:00`),{weekday:'long',day:'numeric',month:'long'})}</span></div>:<><div className="detail-line"><CalendarDays size={17}/><span>{fmtDay(new Date(`${selected.date}T12:00:00`),{weekday:'long',day:'numeric',month:'long'})}</span></div><div className="detail-line"><Clock3 size={17}/><span>{selected.start} · {selected.duration >= 60 ? `${Math.floor(selected.duration/60)}h${selected.duration%60?` ${selected.duration%60}m`:''}` : `${selected.duration} min`}</span></div><div className="detail-line"><Users size={17}/><span>{(assignedStaff(selected).map(id=>staff.find(s=>s.id===id)?.name).filter(Boolean).join(', ')||'Unallocated')}</span></div></>}<button className="primary-btn detail-action" onClick={()=>{setEditorJob(selected);setSelected(null)}}><Check size={16}/> Edit booking</button></div><div className="detail-section"><label>UPCOMING BOOKINGS</label>{connection==='live'&&liveUpcomingBookingsStatus==='loading'?<p className="notes">Loading upcoming bookings…</p>:connection==='live'&&liveUpcomingBookingsStatus==='error'?<p className="notes">Could not load upcoming bookings.</p>:upcomingBookings.length?<><div className="upcoming-booking-list">{upcomingBookings.slice(0,upcomingBookingsExpanded?undefined:1).map(booking=><button className="upcoming-booking" key={booking.id} onClick={()=>{setSelected(booking);setUpcomingBookingsExpanded(false)}}><span className="upcoming-booking-date">{fmtDay(new Date(`${booking.date}T12:00:00`),{weekday:'short',day:'numeric',month:'short'})}{booking.start&&` · ${booking.start}`}</span><span className="upcoming-booking-title">{booking.title}</span>{booking.jobNumber&&<small>{booking.jobNumber}</small>}</button>)}</div>{upcomingBookings.length>1&&<div className="detail-expand-controls"><button className="notes-toggle" aria-expanded={upcomingBookingsExpanded} onClick={()=>setUpcomingBookingsExpanded(value=>!value)}>{upcomingBookingsExpanded?'Show fewer bookings':`Show all ${upcomingBookings.length} bookings`}</button></div>}</>:<p className="notes">No upcoming bookings for this job.</p>}</div><div className="detail-section"><label>{connection==='live'?'JOB DIARY':'JOB NOTES'}</label>{connection==='live'?diaryNoteStatus==='loading'?<p className="notes">Loading job diary…</p>:diaryNoteStatus==='error'?<p className="notes">{diaryNoteError||'Could not load the job diary.'}</p>:diaryNotes.length?<><div className="diary-note-item"><p className="notes">{diaryNotes[0].note}</p><p className="note-date">Added {fmtTimestamp(diaryNotes[0].createDate)}{diaryNotes[0].authorStaffUuid&&<> · By {staff.find(person=>person.id===diaryNotes[0].authorStaffUuid)?.name||'staff member'}</>}</p></div>{diaryNotesExpanded&&diaryNotes.slice(1,1+diaryNotesVisibleCount).map((item,index)=><div className="diary-note-item older-note" key={`${item.createDate}-${index}`}><p className="notes">{item.note}</p><p className="note-date">Added {fmtTimestamp(item.createDate)}{item.authorStaffUuid&&<> · By {staff.find(person=>person.id===item.authorStaffUuid)?.name||'staff member'}</>}</p></div>)}{(diaryNotes.length>1||diaryNotesNextCursor)&&<div className="diary-note-controls">{!diaryNotesExpanded?<button className="notes-toggle" onClick={()=>{setDiaryNotesExpanded(true);setDiaryNotesVisibleCount(Math.min(10,Math.max(0,diaryNotes.length-1)))}}>Show earlier notes</button>:<><button className="notes-toggle" onClick={()=>{setDiaryNotesExpanded(false);setDiaryNotesVisibleCount(0)}}>Collapse notes</button>{(diaryNotesVisibleCount<diaryNotes.length-1||diaryNotesNextCursor)&&<button className="notes-toggle" onClick={revealMoreDiaryNotes} disabled={diaryNotesMoreLoading}>{diaryNotesMoreLoading?'Loading…':'Show 10 more'}</button>}</>}</div>}</>:<p className="notes">No notes found in the job diary.</p>:<p className="notes">{selected.notes}</p>}</div><div className="detail-section"><div className="attachment-heading"><label>JOB FILES</label>{connection==='live'&&regularJobFiles.length>0&&<button className="download-button" onClick={()=>void downloadBundle('files',regularJobFiles)} disabled={downloading!==null}><Download size={14}/>{downloading==='files'?'Preparing…':'Download all'}</button>}</div>{connection!=='live'?<p className="notes">Files are available when connected to ServiceM8.</p>:jobFilesStatus==='loading'?<p className="notes">Loading job files…</p>:jobFilesStatus==='error'?<p className="notes">Could not load job attachments.</p>:regularJobFiles.length?<><div className="job-file-list">{regularJobFiles.slice(0,jobFilesExpanded?regularJobFiles.length:4).map(file=><div className="job-file-row" key={file.uuid}><FileText size={18}/><div className="job-file-info"><b>{file.name}</b><small>{file.timestamp&&<>Added {fmtTimestamp(file.timestamp)}</>}{file.timestamp&&file.authorStaffUuid&&<> · </>}{file.authorStaffUuid&&<>By {staff.find(person=>person.id===file.authorStaffUuid)?.name||'staff member'}</>}</small></div><button className="file-download" aria-label={`Download ${file.name}`} onClick={()=>void downloadOneFile(file)}><Download size={16}/></button></div>)}</div>{regularJobFiles.length>4&&<div className="detail-expand-controls"><button className="notes-toggle" aria-expanded={jobFilesExpanded} onClick={()=>setJobFilesExpanded(value=>!value)}>{jobFilesExpanded?'Show fewer files':`Show all ${regularJobFiles.length} files`}</button></div>}</>:<p className="notes">No other files found for this job.</p>}</div><div className="detail-section"><div className="attachment-heading"><label>JOB PHOTOS</label>{connection==='live'&&jobPhotos.length>0&&<button className="download-button" onClick={()=>void downloadBundle('photos')} disabled={downloading!==null}><Download size={14}/>{downloading==='photos'?'Preparing…':'Download all'}</button>}</div>{connection!=='live'?<p className="notes">Photos are available when connected to ServiceM8.</p>:jobPhotosStatus==='loading'?<p className="notes">Loading job photos…</p>:jobPhotosStatus==='error'?<p className="notes">Could not load photos. Check that the ServiceM8 API key can read job photos.</p>:jobPhotos.length?<><div className="photo-grid">{jobPhotos.slice(0,jobPhotosExpanded?jobPhotos.length:4).map(photo=><button key={photo.uuid} className="photo-tile" onClick={()=>setViewingPhoto(photo)}><img src={photo.url} alt={photo.name}/><span>{photo.name}</span>{(photo.timestamp||photo.authorStaffUuid)&&<small>{photo.timestamp&&<>Added {fmtTimestamp(photo.timestamp)}</>}{photo.timestamp&&photo.authorStaffUuid&&<> · </>}{photo.authorStaffUuid&&<>By {staff.find(person=>person.id===photo.authorStaffUuid)?.name||'staff member'}</>}</small>}</button>)}</div>{jobPhotos.length>4&&<div className="detail-expand-controls"><button className="notes-toggle" aria-expanded={jobPhotosExpanded} onClick={()=>setJobPhotosExpanded(value=>!value)}>{jobPhotosExpanded?'Show fewer photos':`Show all ${jobPhotos.length} photos`}</button></div>}</>:<p className="notes">No photos found for this job.</p>}</div></div>{jobDetailTab==='costings'&&<JobCostings key={selected.serviceM8JobUuid || selected.id} job={selected} connection={connection} connectionCode={connectionCode} staff={staff}/>}<div className="health-safety-panel" hidden={jobDetailTab!=='hs'}><h3>Health &amp; Safety</h3><p className="costings-caption">PDF attachments with titles related to risk assessments, method statements, health and safety, permits or asbestos.</p>{connection!=='live'?<p className="notes">Health and Safety documents are available when connected to ServiceM8.</p>:jobFilesStatus==='loading'?<p className="notes">Loading job attachments…</p>:jobFilesStatus==='error'?<p className="notes">Could not load job attachments.</p>:jobFiles.filter(isHealthSafetyPdf).length?<div className="job-file-list">{jobFiles.filter(isHealthSafetyPdf).map(file=><div className="job-file-row" key={file.uuid}><FileText size={18}/><div className="job-file-info"><b>{file.name}</b><small>{file.timestamp&&<>Added {fmtTimestamp(file.timestamp)}</>}</small></div><button className="file-download" aria-label={`Download ${file.name}`} onClick={()=>void downloadOneFile(file)}><Download size={16}/></button></div>)}</div>:<p className="notes">No matching Health and Safety PDFs found for this job.</p>}</div></aside></div>}
    {viewingPhoto&&<div className="photo-lightbox" onClick={()=>setViewingPhoto(null)}><button className="icon-btn" aria-label="Close photo" onClick={()=>setViewingPhoto(null)}><X size={22}/></button>{jobPhotos.length>1&&<button className="photo-nav previous" aria-label="Previous photo" disabled={jobPhotos.findIndex(photo=>photo.uuid===viewingPhoto.uuid)===0} onClick={event=>{event.stopPropagation();const index=jobPhotos.findIndex(photo=>photo.uuid===viewingPhoto.uuid);if(index>0)setViewingPhoto(jobPhotos[index-1])}}><ArrowLeft size={23}/></button>}<img src={viewingPhoto.url} alt={viewingPhoto.name} onClick={event=>event.stopPropagation()}/>{jobPhotos.length>1&&<button className="photo-nav next" aria-label="Next photo" disabled={jobPhotos.findIndex(photo=>photo.uuid===viewingPhoto.uuid)===jobPhotos.length-1} onClick={event=>{event.stopPropagation();const index=jobPhotos.findIndex(photo=>photo.uuid===viewingPhoto.uuid);if(index<jobPhotos.length-1)setViewingPhoto(jobPhotos[index+1])}}><ArrowRight size={23}/></button>}<span>{viewingPhoto.name}{jobPhotos.length>1&&` · ${jobPhotos.findIndex(photo=>photo.uuid===viewingPhoto.uuid)+1} of ${jobPhotos.length}`}{viewingPhoto.timestamp&&<> · Added {fmtTimestamp(viewingPhoto.timestamp)}</>}{viewingPhoto.authorStaffUuid&&<> · By {staff.find(person=>person.id===viewingPhoto.authorStaffUuid)?.name||'staff member'}</>}</span></div>}
    {editorJob&&<JobEditor job={editorJob} staff={staff} customers={customers} customersLoading={customersLoading} writesEnabled={liveWritesEnabled} saving={savingBooking} onCancel={()=>setEditorJob(null)} onSave={saveJob} onCreateCustomer={createCustomer}/>}
  </div>
}


function AllJobPhotoPreview({ jobUuid, accessCode }: { jobUuid: string; accessCode: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [urls, setUrls] = useState<string[]>([])
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let active = true
    let started = false
    const objectUrls: string[] = []
    const loadPreview = async () => {
      if (started) return
      started = true
      await queueAllJobPhotoPreview(async () => {
        if (!active) return
        try {
          const headers = { 'X-Scheduler-Access-Code': accessCode }
          const response = await fetch(`/api/servicem8/job-photos/${encodeURIComponent(jobUuid)}`, { headers })
          if (!response.ok || !active) return
          const body = await response.json() as { photos?: Omit<JobPhoto, 'url'>[] }
          const photo = body.photos?.[0]
          if (!photo || !active) return
          const image = await fetch(`/api/servicem8/job-photo/${encodeURIComponent(jobUuid)}/${encodeURIComponent(photo.uuid)}`, { headers })
          if (!image.ok || !active) return
          const url = URL.createObjectURL(await image.blob())
          if (!active) { URL.revokeObjectURL(url); return }
          objectUrls.push(url)
          setUrls([url])
        } catch { /* Photo previews are optional in the job list. */ }
      })
    }
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); void loadPreview() }
      }, { rootMargin: '60px' })
      observer.observe(container)
      return () => { active = false; observer.disconnect(); objectUrls.forEach(URL.revokeObjectURL) }
    }
    void loadPreview()
    return () => { active = false; objectUrls.forEach(URL.revokeObjectURL) }
  }, [jobUuid, accessCode])
  return <div className="all-job-photo-backdrop" ref={containerRef} aria-hidden="true">{urls.map((url, index)=><img key={`${jobUuid}-${index}`} src={url} alt="" loading="lazy"/>)}</div>
}

function JobCostings({ job, connection, connectionCode, staff }: { job: Job; connection: 'live'; connectionCode: string; staff: Staff[] }) {
  type MiscCost = { id: string; amount: number }
  type CostAdjustments = { includedInvoiceUuids: string[]; miscCosts: MiscCost[]; materialMarkup?: string }
  const storageKey = `alectrifix-costings-adjustments-v1-${job.serviceM8JobUuid || job.id}`
  const [rows, setRows] = useState<JobCostingRow[]>([])
  const [visits, setVisits] = useState<JobVisit[]>([])
  const [supplierInvoices, setSupplierInvoices] = useState<SupplierInvoice[]>([])
  const [visitsExpanded, setVisitsExpanded] = useState(false)
  const [quotedPrice, setQuotedPrice] = useState<string | null>(null)
  const [status, setStatus] = useState<'loading'|'loaded'|'error'>('loading')
  const [hourlyRate, setHourlyRate] = useState(() => localStorage.getItem('alectrifix-costings-hourly-rate-v1') || '')
  const [miscInput, setMiscInput] = useState('')
  const [adjustments, setAdjustments] = useState<CostAdjustments>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || '{"includedInvoiceUuids":[],"miscCosts":[]}') as CostAdjustments } catch { return { includedInvoiceUuids: [], miscCosts: [] } }
  })
  const [multipliers, setMultipliers] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('alectrifix-costings-multipliers-v1') || '{}') as Record<string, string> } catch { return {} }
  })
  useEffect(() => { localStorage.setItem('alectrifix-costings-hourly-rate-v1', hourlyRate) }, [hourlyRate])
  useEffect(() => { localStorage.setItem('alectrifix-costings-multipliers-v1', JSON.stringify(multipliers)) }, [multipliers])
  useEffect(() => { localStorage.setItem(storageKey, JSON.stringify(adjustments)) }, [storageKey, adjustments])
  useEffect(() => {
    if (connection !== 'live' || !job.serviceM8JobUuid) { setRows([]); setVisits([]); setSupplierInvoices([]); setStatus('loaded'); return }
    let current = true
    setStatus('loading')
    setVisitsExpanded(false)
    fetch(`/api/servicem8/job-costings/${encodeURIComponent(job.serviceM8JobUuid)}`, { headers: { 'X-Scheduler-Access-Code': connectionCode } })
      .then(async response => {
        const body = await response.json() as { rows: JobCostingRow[]; visits: JobVisit[]; supplierInvoices?: SupplierInvoice[]; quotedPrice: string | null; error?: string }
        if (!response.ok) throw new Error(body.error || 'Could not load recorded job hours.')
        return body
      })
      .then(body => { if (current) { setRows(body.rows); setVisits(body.visits ?? []); setSupplierInvoices(body.supplierInvoices ?? []); setQuotedPrice(body.quotedPrice ?? null); setStatus('loaded') } })
      .catch(() => { if (current) setStatus('error') })
    return () => { current = false }
  }, [connection, connectionCode, job.serviceM8JobUuid])
  if (connection !== 'live') return <div className="costings-panel"><h3>Recorded hours by staff member</h3><p className="notes">Connect to ServiceM8 to view recorded hours for this job.</p></div>
  if (status === 'loading') return <div className="costings-panel"><h3>Recorded hours by staff member</h3><p className="notes">Loading recorded hours…</p></div>
  if (status === 'error') return <div className="costings-panel"><h3>Recorded hours by staff member</h3><p className="notes">Could not load recorded job hours.</p></div>
  const totalMinutes = rows.reduce((total, row) => total + row.minutes, 0)
  const formatHours = (minutes: number) => `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`
  const rate = Math.max(0, Number.parseFloat(hourlyRate) || 0)
  const costFor = (row: JobCostingRow) => row.minutes / 60 * rate * (Number.parseFloat(multipliers[row.staffUuid] || '1') || 1)
  const labourTotal = rows.reduce((total, row) => total + costFor(row), 0)
  const currency = (amount: number) => amount.toLocaleString('en-GB', { style: 'currency', currency: 'GBP' })
  const invoiceAmount = (invoice: SupplierInvoice) => {
    const invoiceTotal = invoice.invoiceTotal || invoice.amountDue
    const inclusiveAmount = invoiceTotal ? Number.parseFloat(invoiceTotal.replace(/[^0-9.-]/g, '')) : Number.NaN
    return Number.isFinite(inclusiveAmount) ? inclusiveAmount / 1.2 : Number.NaN
  }
  const includedInvoices = supplierInvoices.filter(invoice => adjustments.includedInvoiceUuids.includes(invoice.uuid))
  const materialsCost = includedInvoices.reduce((total, invoice) => total + (Number.isFinite(invoiceAmount(invoice)) ? invoiceAmount(invoice) : 0), 0)
  const materialMarkupRate = ['0', '5', '10', '20'].includes(adjustments.materialMarkup || '0') ? Number(adjustments.materialMarkup || '0') : 0
  const materialMarkupAmount = materialsCost * materialMarkupRate / 100
  const materialsTotal = materialsCost + materialMarkupAmount
  const miscTotal = adjustments.miscCosts.reduce((total, cost) => total + cost.amount, 0)
  const totalExVat = labourTotal + materialsTotal + miscTotal
  const vatAmount = (labourTotal + materialsTotal) * 0.2
  const totalIncVat = totalExVat + vatAmount
  const quotedAmount = quotedPrice === null ? Number.NaN : Number.parseFloat(quotedPrice)
  const quotedExclusiveAmount = quotedAmount / 1.2
  const addInvoice = (uuid: string) => setAdjustments(current => current.includedInvoiceUuids.includes(uuid) ? current : { ...current, includedInvoiceUuids: [...current.includedInvoiceUuids, uuid] })
  const removeInvoice = (uuid: string) => setAdjustments(current => ({ ...current, includedInvoiceUuids: current.includedInvoiceUuids.filter(id => id !== uuid) }))
  const addMiscCost = () => {
    const amount = Number.parseFloat(miscInput)
    if (!Number.isFinite(amount) || amount < 0) return
    setAdjustments(current => ({ ...current, miscCosts: [...current.miscCosts, { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, amount }] }))
    setMiscInput('')
  }
  return <div className="costings-panel">
    <h3>Recorded hours by staff member</h3>
    <p className="costings-caption">Based on ServiceM8 activities marked as recorded. The hourly rate and multipliers are saved on this device and used for this estimate.</p>
    {Number.isFinite(quotedAmount) && <div className="costings-quoted-price"><span className="costings-quoted-heading">Quoted price</span><div><small>Ex VAT</small><b>{currency(quotedExclusiveAmount)}</b></div><div><small>Inc VAT</small><b>{currency(quotedAmount)}</b></div><p>Ex-VAT amount calculated assuming the ServiceM8 quoted price includes 20% VAT.</p></div>}
    <label className="costings-rate-label" htmlFor="costings-hourly-rate">Hourly rate (£)</label>
    <div className="costings-rate-field"><span>£</span><input id="costings-hourly-rate" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={hourlyRate} onChange={event => setHourlyRate(event.target.value)}/><small>per hour</small></div>
    {rows.length ? <div className="costings-list">{rows.map(row => { const multiplier = multipliers[row.staffUuid] || '1'; return <div className="costings-row" key={row.staffUuid}><div className="costings-person"><span>{row.staffName || staff.find(person => person.id === row.staffUuid)?.name || 'Staff member'}</span><b>{currency(costFor(row))}</b></div><div className="costings-hours"><span>{formatHours(row.minutes)}</span><label className="costings-multiplier-label" htmlFor={`costings-multiplier-${row.staffUuid}`}>Multiplier</label><select id={`costings-multiplier-${row.staffUuid}`} aria-label={`Multiplier for ${row.staffName}`} value={multiplier} onChange={event => setMultipliers(current => ({ ...current, [row.staffUuid]: event.target.value }))}><option value="0.5">0.5x</option><option value="0.7">0.7x</option><option value="0.9">0.9x</option><option value="1">1x</option></select></div></div> })}</div> : <p className="notes">No recorded hours found for this job yet.</p>}
    <div className="costings-total"><span>Labour Total · {formatHours(totalMinutes)}</span><b>{currency(labourTotal)}</b></div>
    <div className="costings-total costings-subtotal"><span>Materials Total (with markup)</span><b>{currency(materialsTotal)}</b></div>
    <div className="costings-markup-row"><label htmlFor="costings-material-markup">Material Markup</label><select id="costings-material-markup" value={adjustments.materialMarkup || '0'} onChange={event => setAdjustments(current => ({ ...current, materialMarkup: event.target.value }))}><option value="0">Cost</option><option value="5">5%</option><option value="10">10%</option><option value="20">20%</option></select><span>{materialMarkupAmount > 0 ? `+${currency(materialMarkupAmount)}` : 'No markup'}</span></div>
    <section className="costings-supplier-invoices"><h3>Supplier invoices</h3>{supplierInvoices.length ? <div className="costings-supplier-list">{supplierInvoices.map(invoice => {
      const included = adjustments.includedInvoiceUuids.includes(invoice.uuid)
      const amount = invoiceAmount(invoice)
      const invoiceTotal = invoice.invoiceTotal || invoice.amountDue
      const totalIncVat = invoiceTotal ? Number.parseFloat(invoiceTotal.replace(/[^0-9.-]/g, '')) : Number.NaN
      const amountLabel = Number.isFinite(totalIncVat) ? `Invoice total inc VAT ${currency(totalIncVat)}` : 'Invoice total unavailable'
      return <div className={`costings-supplier-row${included ? ' is-included' : ''}`} key={invoice.uuid}><div className="costings-supplier-info"><b>{invoice.supplier || 'Supplier not identified'}</b><span>{invoice.invoiceNumber ? `Invoice ${invoice.invoiceNumber}` : invoice.name}{invoice.timestamp && <> · {fmtTimestamp(invoice.timestamp)}</>}</span><span>Materials calculation uses the ex-VAT equivalent at 20%.</span><strong>{amountLabel}</strong></div>{included ? <button className="costings-remove-button" onClick={() => removeInvoice(invoice.uuid)}>Remove</button> : <button className="costings-add-button" disabled={!Number.isFinite(amount)} onClick={() => addInvoice(invoice.uuid)}>Add</button>}</div>
    })}</div> : <p className="notes">No supplier invoice details were found for this job.</p>}</section>
    <section className="costings-misc"><h3>Misc Costs</h3><p className="costings-caption">Add a one-off cost to this job. These figures are saved on this device.</p><div className="costings-misc-entry"><label className="costings-misc-field"><span>£</span><input aria-label="Misc cost amount" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={miscInput} onChange={event => setMiscInput(event.target.value)}/></label><button className="costings-add-button" disabled={!miscInput || !Number.isFinite(Number.parseFloat(miscInput)) || Number.parseFloat(miscInput) < 0} onClick={addMiscCost}>Add cost</button></div>{adjustments.miscCosts.length > 0 && <div className="costings-misc-list">{adjustments.miscCosts.map(cost => <div className="costings-misc-row" key={cost.id}><span>Misc cost</span><b>{currency(cost.amount)}</b><button className="costings-remove-button" onClick={() => setAdjustments(current => ({ ...current, miscCosts: current.miscCosts.filter(item => item.id !== cost.id) }))}>Remove</button></div>)}</div>}</section>
    <div className="costings-total costings-grand-total"><span>Total (ex VAT)</span><b>{currency(totalExVat)}</b></div>
    <div className="costings-total costings-vat-total"><span>VAT (20% on labour and materials)</span><b>{currency(vatAmount)}</b></div>
    <div className="costings-total costings-grand-total costings-inc-vat"><span>Total inc VAT</span><b>{currency(totalIncVat)}</b></div>
    <section className="costings-visits"><h3>On-site clock-ins</h3>{visits.length ? <><div className="costings-visit-list">{visits.slice(0, visitsExpanded ? visits.length : 10).map(visit => <div className="costings-visit-row" key={visit.id}><b>{visit.staffName || staff.find(person => person.id === visit.staffUuid)?.name || 'Staff member'}</b><span>{fmtTimestamp(visit.startDate)}{visit.minutes !== null && <> · {formatHours(visit.minutes)}</>}</span></div>)}</div>{visits.length > 10 && <button className="notes-toggle costings-visits-toggle" aria-expanded={visitsExpanded} onClick={() => setVisitsExpanded(value => !value)}>{visitsExpanded ? 'Show 10 clock-ins' : `Show all ${visits.length} clock-ins`}</button>}</> : <p className="notes">No on-site clock-ins found for this job.</p>}</section>
  </div>
}

type BoundaryState = { failed: boolean; message: string }
class SchedulerErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { failed: false, message: '' }
  static getDerivedStateFromError(error: Error): BoundaryState { return { failed: true, message: error.message || error.name || 'Unknown rendering error' } }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('Alectrifix scheduler render error', error, info.componentStack) }
  render() {
    if (this.state.failed) return <main className="scheduler-error"><h1>The schedule hit a problem</h1><p>Your data has not been cleared. Refresh the page to reopen the scheduler.</p>{this.state.message&&<p className="scheduler-error-detail">Diagnostic: {this.state.message}</p>}<button className="primary-btn" onClick={() => window.location.reload()}>Refresh schedule</button></main>
    return this.props.children
  }
}
export default function App() { return <SchedulerErrorBoundary><SchedulerApp /></SchedulerErrorBoundary> }

type DispatchPreview = { start: number; duration: number; targetStaffId: string; left: number; top: number; width: number }
type DispatchPointerSession = { pointerId: number; startX: number; startY: number; startMinutes: number; duration: number; mode: 'move'|'resize'; active: boolean; capture: boolean; element: HTMLDivElement; laneWidth: number }
function DispatchJob({ job, sourceStaffId, editable, onClick, onPropose }: { job: Job; sourceStaffId: string; editable: boolean; onClick: () => void; onPropose: (change: PendingScheduleChange) => void }) {
  const [preview, setPreview] = useState<DispatchPreview | null>(null)
  const previewRef = useRef<DispatchPreview | null>(null)
  const sessionRef = useRef<DispatchPointerSession | null>(null)
  const timerRef = useRef<number | null>(null)
  const skipClickRef = useRef(false)
  const setCurrentPreview = (value: DispatchPreview | null) => { previewRef.current = value; setPreview(value) }
  const clearTimer = () => { if (timerRef.current !== null) { window.clearTimeout(timerRef.current); timerRef.current = null } }
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!editable || event.isPrimary === false || event.pointerType === 'touch' || (event.pointerType === 'mouse' && event.button !== 0)) return
    const isTouchFallback = String(event.pointerType) === 'touch-fallback'
    const sourceLane = [...document.querySelectorAll<HTMLElement>('.dispatch-lane[data-staff-id]')].find(lane => lane.dataset.staffId === sourceStaffId)
    if (!sourceLane) return
    const mode = (event.target as HTMLElement).closest('.dispatch-resize-handle') ? 'resize' : 'move'
    const session: DispatchPointerSession = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startMinutes: minutes(job.start), duration: job.duration, mode, active: false, capture: !isTouchFallback, element: event.currentTarget, laneWidth: sourceLane.getBoundingClientRect().width }
    sessionRef.current = session
    skipClickRef.current = false
    timerRef.current = window.setTimeout(() => {
      if (sessionRef.current !== session) return
      session.active = true
      skipClickRef.current = true
      if (session.capture) try { session.element.setPointerCapture(session.pointerId) } catch {}
      const rect = sourceLane.getBoundingClientRect()
      const visibleDuration = Math.max(15, Math.min(job.duration, 1020 - session.startMinutes))
      setCurrentPreview({ start: session.startMinutes, duration: job.duration, targetStaffId: sourceStaffId, left: rect.left + (session.startMinutes - 420) / 600 * rect.width, top: rect.top + 12, width: visibleDuration / 600 * rect.width })
    }, 380)
  }
  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current
    if (!session || session.pointerId !== event.pointerId) return
    if (!session.active) {
      if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) > 10) { clearTimer(); sessionRef.current = null }
      return
    }
    event.preventDefault()
    const lanes = [...document.querySelectorAll<HTMLElement>('.dispatch-lane[data-staff-id]')]
    const targetLane = lanes.find(lane => { const rect = lane.getBoundingClientRect(); return event.clientY >= rect.top && event.clientY <= rect.bottom }) || lanes.find(lane => lane.dataset.staffId === sourceStaffId)
    if (!targetLane) return
    const targetRect = targetLane.getBoundingClientRect()
    const snap = (delta: number) => Math.round(delta / 15) * 15
    const start = session.mode === 'move' ? Math.max(420, Math.min(1005, session.startMinutes + snap((event.clientX - session.startX) * 600 / session.laneWidth))) : session.startMinutes
    const duration = session.mode === 'resize' ? Math.max(15, Math.min(720, session.duration + snap((event.clientX - session.startX) * 600 / session.laneWidth))) : session.duration
    const visibleDuration = Math.max(15, Math.min(duration, 1020 - start))
    setCurrentPreview({ start, duration, targetStaffId: targetLane.dataset.staffId || sourceStaffId, left: targetRect.left + (start - 420) / 600 * targetRect.width, top: targetRect.top + 12, width: visibleDuration / 600 * targetRect.width })
  }
  const pointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    clearTimer()
    const session = sessionRef.current
    if (!session || session.pointerId !== event.pointerId) return
    sessionRef.current = null
    if (!session.active) return
    const next = previewRef.current
    setCurrentPreview(null)
    if (session.capture) try { if (session.element.hasPointerCapture(session.pointerId)) session.element.releasePointerCapture(session.pointerId) } catch {}
    window.setTimeout(() => { skipClickRef.current = false }, 0)
    if (!next) return
    const currentStaffIds = assignedStaff(job)
    let staffIds = currentStaffIds
    if (next.targetStaffId !== sourceStaffId) {
      staffIds = currentStaffIds.filter(id => id !== sourceStaffId)
      if (!staffIds.includes(next.targetStaffId)) staffIds = [...staffIds, next.targetStaffId]
    }
    const updated: Job = { ...job, start: timeLabel(next.start), duration: next.duration, staffIds, staffId: undefined }
    if (updated.start !== job.start || updated.duration !== job.duration || staffIds.join('|') !== currentStaffIds.join('|')) onPropose({ original: job, updated })
  }
  const cancelPointer = () => { clearTimer(); sessionRef.current = null; skipClickRef.current = false; setCurrentPreview(null) }
  type TouchPoint = { identifier: number; clientX: number; clientY: number }
  const touchPointer = (touch: TouchPoint, target: EventTarget | null, currentTarget: HTMLDivElement, preventDefault: () => void = () => {}) => ({ pointerId: touch.identifier, pointerType: 'touch-fallback', isPrimary: true, button: 0, clientX: touch.clientX, clientY: touch.clientY, target: target as EventTarget, currentTarget, preventDefault }) as unknown as ReactPointerEvent<HTMLDivElement>
  const touchStart = (event: ReactTouchEvent<HTMLDivElement>) => { if (event.touches.length !== 1) return; const touch = event.changedTouches[0]; if (touch) pointerDown(touchPointer(touch, event.target, event.currentTarget)) }
  const changedTouch = (event: ReactTouchEvent<HTMLDivElement>) => { const id = sessionRef.current?.pointerId; for (let index = 0; index < event.changedTouches.length; index++) { const touch = event.changedTouches[index]; if (touch.identifier === id) return touch } return null }
  const touchMove = (event: ReactTouchEvent<HTMLDivElement>) => { const touch = changedTouch(event); if (touch) pointerMove(touchPointer(touch, event.target, event.currentTarget, () => event.preventDefault())) }
  const touchEnd = (event: ReactTouchEvent<HTMLDivElement>) => { const touch = changedTouch(event); if (touch) pointerUp(touchPointer(touch, event.target, event.currentTarget)) }
  const touchCancel = (event: ReactTouchEvent<HTMLDivElement>) => { if (changedTouch(event)) cancelPointer() }
  const start = minutes(job.start)
  const shownDuration = Math.max(15, Math.min(job.duration, 1020 - start))
  return <>
    <div role="button" tabIndex={0} aria-label={`${job.customer}, ${job.title}, ${job.start}, ${job.duration} minutes. ${editable ? 'Press and hold to move; use the right handle to resize.' : 'Open job details.'}`} title={editable ? 'Press and hold to move · hold the right handle to resize' : 'Open job details'} className={`dispatch-job dispatch-job-${job.status.toLowerCase().replace(/\s+/g,'-')} ${jobPictogramClass(job.title)}${preview?' is-dragging':''}`} style={{left:`${(start-420)/600*100}%`,width:`${Math.max(shownDuration/600*100,3)}%`,background:dispatchStatusColor(job.status,job.color)}} onClick={()=>{if(skipClickRef.current){skipClickRef.current=false;return}onClick()}} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onClick()}}} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelPointer} onTouchStart={touchStart} onTouchMove={touchMove} onTouchEnd={touchEnd} onTouchCancel={touchCancel} onContextMenu={event=>event.preventDefault()}>
      <b>{job.customer}</b><span>{job.start} · {job.title}</span>{job.jobNumber&&<span className="dispatch-job-number">{job.jobNumber}</span>}<span className="dispatch-job-duration">{Math.floor(job.duration/60)}h{job.duration%60?` ${job.duration%60}m`:''}</span><i className="dispatch-resize-handle" aria-hidden="true"/>
    </div>
    {preview&&createPortal(<div className="dispatch-drag-preview" style={{left:preview.left,top:preview.top,width:preview.width}}><b>{job.customer}</b><span>{timeLabel(preview.start)} · {job.title}</span></div>,document.body)}
  </>
}

function JobCard({job,onClick}:{job:Job;onClick:()=>void}) {
  return <button className="job-card" style={{background:job.color}} onClick={onClick}><div className="job-identifiers"><span className="job-time">{job.start}</span>{job.jobNumber&&<span className="job-number">{job.jobNumber}</span>}</div><b>{job.customer}</b><span className="job-customer">{job.title}</span><span className="job-card-foot"><span className={`mini-status ${job.status.toLowerCase().replace(' ','-')}`}/>{job.status}<span>·</span>{Math.floor(job.duration/60)}h{job.duration%60?` ${job.duration%60}m`:''}</span></button>
}


function JobEditor({job,staff,customers,customersLoading,writesEnabled,saving,onCancel,onSave,onCreateCustomer}:{job:Job;staff:Staff[];customers:Customer[];customersLoading:boolean;writesEnabled:boolean;saving:boolean;onCancel:()=>void;onSave:(job:Job)=>Promise<string|null>;onCreateCustomer:(details:{name:string;address:string;postcode:string})=>Promise<{customer?:Customer;error?:string}>}) {
  const [draft,setDraft]=useState<Job>(job)
  const [staffIds,setStaffIds]=useState<string[]>(assignedStaff(job))
  const [scheduleNow,setScheduleNow]=useState(!job.isUnscheduled)
  const [error,setError]=useState('')
  const [customerQuery,setCustomerQuery]=useState('')
  const [customerSuggestionsOpen,setCustomerSuggestionsOpen]=useState(false)
  const [customerMode,setCustomerMode]=useState<'existing'|'new'>('existing')
  const [newCustomerName,setNewCustomerName]=useState('')
  const [newCustomerAddress,setNewCustomerAddress]=useState('')
  const [newCustomerPostcode,setNewCustomerPostcode]=useState('')
  const [creatingCustomer,setCreatingCustomer]=useState(false)
  const [submitting,setSubmitting]=useState(false)
  const change=(field:keyof Job,value:string|number)=>setDraft(current=>({...current,[field]:value}))
  const toggleStaff=(id:string)=>setStaffIds(current=>current.includes(id)?current.filter(item=>item!==id):[...current,id])
  const isNew=job.title==='' && job.customer==''
  const chooseCustomer=(uuid:string)=>{
    const customer=customers.find(item=>item.uuid===uuid)
    setDraft(current=>({...current,companyUuid:uuid,customer:customer?.name||'',phone:customer?.phone||'',address:customer?.address||'',postcode:customer?.postcode||''}))
    setCustomerQuery(customer?.name||'')
    setCustomerSuggestionsOpen(false)
  }
  const submit=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault(); setError('')
    if(!draft.companyUuid||(scheduleNow&&!staffIds.length)){setError(scheduleNow?'Choose a customer and assign at least one staff member.':'Choose a ServiceM8 customer.');return}
    setSubmitting(true)
    const failure=await onSave({...draft,isUnscheduled:!scheduleNow,staffIds:scheduleNow?staffIds:[],staffId:scheduleNow&&staffIds.length===1?staffIds[0]:undefined,status:scheduleNow&&staffIds.length?(draft.status==='Unallocated'?'Confirmed':draft.status):'Unallocated'})
    if(failure)setError(failure)
    setSubmitting(false)
  }
  const submitCustomer=async()=>{
    setError('')
    if(!newCustomerName.trim()){setError('Enter the customer name.');return}
    setCreatingCustomer(true)
    const result=await onCreateCustomer({name:newCustomerName.trim(),address:newCustomerAddress.trim(),postcode:newCustomerPostcode.trim()})
    if(result.customer){
      setDraft(current=>({...current,companyUuid:result.customer!.uuid,customer:result.customer!.name,address:result.customer!.address||'',postcode:result.customer!.postcode||'',phone:result.customer!.phone||''}))
      setCustomerQuery(result.customer.name)
      setCustomerMode('existing')
    } else setError(result.error||'Could not create this ServiceM8 customer.')
    setCreatingCustomer(false)
  }
  return <div className="modal-backdrop editor-backdrop" onClick={onCancel}><section className="job-editor" role="dialog" aria-modal="true" aria-labelledby="editor-title" onClick={e=>e.stopPropagation()}>
    <div className="editor-heading"><div><span className="eyebrow">SERVICEM8 <span>/</span> BOOKING</span><h2 id="editor-title">{isNew?'Create booking':'Edit booking'}</h2></div><button type="button" className="icon-btn" onClick={onCancel} aria-label="Close"><X size={19}/></button></div>
    {!writesEnabled&&<p className="save-review-note">Live saving to ServiceM8 is disabled for this app.</p>}
    {isNew&&!customers.length&&<p className="save-review-note">{customersLoading?'Loading existing ServiceM8 customers…':'No customers loaded yet. Close and choose New ServiceM8 booking again to reload the list.'}</p>}
    <form onSubmit={submit}>
      <div className="form-grid"><label className="schedule-choice form-wide"><input type="checkbox" checked={scheduleNow} onChange={e=>setScheduleNow(e.target.checked)}/><span><b>Schedule this job now</b><small>Turn this off to create or keep the job without a booking.</small></span></label><label className="form-wide">Job description<input required autoFocus value={draft.title} onChange={e=>change('title',e.target.value)} placeholder="e.g. Consumer unit upgrade"/></label>
        {isNew?<div className="form-wide customer-field"><label>{customerMode==='existing'?'Existing customer':'New customer'}</label>{customerMode==='existing'?<><div className="customer-combobox"><input type="search" role="combobox" aria-autocomplete="list" aria-expanded={customerSuggestionsOpen} aria-controls="customer-suggestions" value={customerQuery} onFocus={()=>setCustomerSuggestionsOpen(true)} onKeyDown={e=>{if(e.key==='Escape')setCustomerSuggestionsOpen(false)}} onChange={e=>{setCustomerQuery(e.target.value);setCustomerSuggestionsOpen(true);setDraft(current=>({...current,companyUuid:undefined,customer:'',phone:'',address:'',postcode:''}))}} placeholder="Start typing a customer name…"/>{customerSuggestionsOpen&&customerQuery.trim()&&<div className="customer-suggestions" id="customer-suggestions" role="listbox">{customers.filter(customer=>customer.name.toLowerCase().includes(customerQuery.trim().toLowerCase())).slice(0,8).map(customer=><button type="button" role="option" aria-selected={draft.companyUuid===customer.uuid} key={customer.uuid} onClick={()=>chooseCustomer(customer.uuid)}><b>{customer.name}</b>{customer.address&&<small>{customer.address}</small>}</button>)}{customers.filter(customer=>customer.name.toLowerCase().includes(customerQuery.trim().toLowerCase())).length===0&&<p>No matching customers</p>}</div>}</div>{draft.companyUuid&&<small className="customer-selected">Selected: {draft.customer}</small>}<button type="button" className="customer-mode-button" onClick={()=>{setCustomerMode('new');setCustomerSuggestionsOpen(false);setError('')}}>+ Create a new customer</button></>:<><input required value={newCustomerName} onChange={e=>setNewCustomerName(e.target.value)} placeholder="Customer or company name"/><div className="new-customer-address"><input value={newCustomerAddress} onChange={e=>setNewCustomerAddress(e.target.value)} placeholder="Street address"/><input value={newCustomerPostcode} onChange={e=>setNewCustomerPostcode(e.target.value)} placeholder="Postcode"/></div><div className="new-customer-actions"><button type="button" className="customer-mode-button" onClick={()=>setCustomerMode('existing')}>Back to existing customers</button><button type="button" className="customer-create-button" disabled={!writesEnabled||creatingCustomer} onClick={()=>void submitCustomer()}>{creatingCustomer?'Creating…':'Create customer'}</button></div></>}</div>:<label>Customer name<input required value={draft.customer} readOnly onChange={e=>change('customer',e.target.value)} placeholder="Customer name"/></label>}
        <label className="form-wide">Job address<input value={draft.address} onChange={e=>change('address',e.target.value)} placeholder="Street address"/></label>
        {scheduleNow&&<fieldset className="staff-picker form-wide"><legend>Assign staff <span>Select everyone booked on this job</span></legend><div className="staff-picker-list">{staff.map(person=><label key={person.id} className={staffIds.includes(person.id)?'checked':''}><input type="checkbox" checked={staffIds.includes(person.id)} onChange={()=>toggleStaff(person.id)}/><span className="picker-avatar" style={{background:person.color}}>{person.initials}</span><span>{person.name}<small>{person.role}</small></span></label>)}</div>{staffIds.length===0&&<small className="unallocated-hint">Assign at least one staff member to schedule this booking.</small>}</fieldset>}
        <label>Job date<input required type="date" value={draft.date} onChange={e=>change('date',e.target.value)}/></label>
        {scheduleNow&&<><label>Start time<input required type="time" value={draft.start} onChange={e=>change('start',e.target.value)}/></label>
        <label>Duration<select value={draft.duration} onChange={e=>change('duration',Number(e.target.value))}><option value={30}>30 minutes</option><option value={60}>1 hour</option><option value={90}>1.5 hours</option><option value={120}>2 hours</option><option value={150}>2.5 hours</option><option value={180}>3 hours</option><option value={240}>4 hours</option><option value={300}>5 hours</option><option value={360}>6 hours</option><option value={420}>7 hours</option><option value={480}>8 hours</option><option value={540}>9 hours</option><option value={600}>10 hours</option><option value={660}>11 hours</option><option value={720}>12 hours</option></select></label>
        </>}
        <label className="form-wide">Job notes<textarea rows={3} value={draft.notes} onChange={e=>change('notes',e.target.value)} placeholder="Access details, parts, or instructions"/></label>
      </div>
      {error&&<p className="editor-error" role="alert">{error}</p>}
      <div className="editor-actions"><button type="button" className="cancel-btn" onClick={onCancel}>Cancel</button><button type="submit" className="primary-btn" disabled={submitting||saving||!writesEnabled}><Check size={16}/>{submitting||saving?'Saving…':isNew?'Create booking':'Save changes'}</button></div>
    </form>
  </section></div>
}
