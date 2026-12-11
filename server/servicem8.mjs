import { timingSafeEqual } from 'node:crypto'
import ICAL from 'ical.js'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const API_ROOT = 'https://api.servicem8.com/api_1.0'


async function fetchIcloudCalendarFeed(rawUrl) {
  let current = String(rawUrl).trim().replace(/^webcal:/i, 'https:')
  for (let redirects = 0; redirects <= 4; redirects += 1) {
    const url = new URL(current)
    if (url.protocol !== 'https:' || !(url.hostname === 'icloud.com' || url.hostname.endsWith('.icloud.com'))) throw new Error('Only HTTPS iCloud calendar feeds are supported.')
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), headers: { Accept: 'text/calendar, text/plain;q=0.9' } })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === 4) throw new Error('Too many calendar redirects.')
      const location = response.headers.get('location')
      if (!location) throw new Error('Missing calendar redirect location.')
      current = new URL(location, url).toString()
      continue
    }
    if (!response.ok) throw new Error('Calendar feed request failed.')
    if (Number(response.headers.get('content-length') || 0) > 5 * 1024 * 1024) throw new Error('Calendar feed is too large.')
    const body = await response.text()
    if (Buffer.byteLength(body, 'utf8') > 5 * 1024 * 1024 || !body.includes('BEGIN:VCALENDAR')) throw new Error('Invalid iCalendar feed.')
    return body
  }
  throw new Error('Could not load iCloud calendar feed.')
}

function parseIcloudCalendarEvents(ics, rangeFrom, rangeTo) {
  const root = new ICAL.Component(ICAL.parse(ics))
  const result = []
  const dateKey = value => `${value.year}-${String(value.month).padStart(2, '0')}-${String(value.day).padStart(2, '0')}`
  const add = (event, start, end, id) => {
    const calendarDate = dateKey(start)
    const endCalendarDate = dateKey(end)
    if (endCalendarDate < rangeFrom || calendarDate > rangeTo || event.status === 'CANCELLED') return
    result.push({ id, title: event.summary || 'Personal event', start: start.toJSDate().toISOString(), end: end.toJSDate().toISOString(), calendarDate, endCalendarDate, startMinute: start.hour * 60 + start.minute, endMinute: end.hour * 60 + end.minute, allDay: Boolean(start.isDate) })
  }
  for (const component of root.getAllSubcomponents('vevent')) {
    const event = new ICAL.Event(component)
    if (!component.getFirstProperty('rrule')) {
      add(event, event.startDate, event.endDate, `${event.uid}:${event.startDate.toString()}`)
      continue
    }
    const expansion = new ICAL.RecurExpansion({ component, dtstart: event.startDate })
    let occurrence
    let count = 0
    while ((occurrence = expansion.next()) && count < 20000) {
      const details = event.getOccurrenceDetails(occurrence)
      const startsOn = dateKey(details.startDate)
      if (startsOn > rangeTo) break
      add(event, details.startDate, details.endDate, `${event.uid}:${details.startDate.toString()}`)
      count += 1
    }
  }
  return result.sort((a, b) => a.start.localeCompare(b.start))
}

export function serviceM8Plugin(apiKey, accessCode, writesEnabled = false, personalCalendar = {}, deploymentAuth = {}) {
  let activeCompanies = null
  let activeCompaniesFetchedAt = 0
  let activeCompaniesPromise = null
  let bankHolidaysCache = null
  let bankHolidaysFetchedAt = 0
  const getActiveCompanies = async () => {
    if (activeCompanies && Date.now() - activeCompaniesFetchedAt < 5 * 60 * 1000) return activeCompanies
    if (!activeCompaniesPromise) {
      activeCompaniesPromise = getAllPages('company.json', 'active eq 1', apiKey)
        .then(companies => { activeCompanies = companies; activeCompaniesFetchedAt = Date.now(); return companies })
        .finally(() => { activeCompaniesPromise = null })
    }
    return activeCompaniesPromise
  }
  return {
    name: 'alectrifix-servicem8-readonly',
    configurePreviewServer(server) {
      const username = String(deploymentAuth.username || '')
      const password = String(deploymentAuth.password || '')
      if (!username || password.length < 20) throw new Error('Set APP_USERNAME and a private APP_PASSWORD of at least 20 characters before starting the hosted app.')
      const expected = Buffer.from(`${username}:${password}`)
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url || '/', 'http://localhost').pathname
        if (pathname === '/healthz') { res.statusCode = 200; res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}'); return }
        const match = String(req.headers.authorization || '').match(/^Basic\s+(.+)$/i)
        const supplied = match ? Buffer.from(match[1], 'base64') : Buffer.alloc(0)
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
          res.statusCode = 401
          res.setHeader('WWW-Authenticate', 'Basic realm="Alectrifix Scheduler", charset="UTF-8"')
          res.setHeader('Cache-Control', 'no-store')
          res.end('Sign in to use the Alectrifix Scheduler.')
          return
        }
        next()
      })
      serviceM8Plugin(apiKey, accessCode, writesEnabled, personalCalendar).configureServer(server)
    },
    configureServer(server) {
      server.middlewares.use('/api/uk-bank-holidays', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!accessCode || !hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The access code is incorrect.' })); return }
        try {
          if (!bankHolidaysCache || Date.now() - bankHolidaysFetchedAt > 12 * 60 * 60 * 1000) {
            const response = await fetch('https://www.gov.uk/bank-holidays.json', { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
            if (!response.ok) throw new Error('Could not retrieve the GOV.UK bank holiday list.')
            const body = await response.json()
            const events = body?.['england-and-wales']?.events
            if (!Array.isArray(events)) throw new Error('The GOV.UK bank holiday list was not in the expected format.')
            bankHolidaysCache = events.filter(event => isValidDateKey(event.date) && typeof event.title === 'string').map(event => ({ date: event.date, title: event.title }))
            bankHolidaysFetchedAt = Date.now()
          }
          res.end(JSON.stringify({ holidays: bankHolidaysCache }))
        } catch {
          res.statusCode = 502
          res.end(JSON.stringify({ error: 'Could not load England bank holidays from GOV.UK.' }))
        }
      })
      server.middlewares.use('/api/icloud-calendar/config', (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        const configured = Boolean(personalCalendar.icsUrl && personalCalendar.accessCode)
        res.end(JSON.stringify({ configured }))
      })
      server.middlewares.use('/api/icloud-calendar/events', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'iCloud calendar is read-only.' })); return }
        if (!personalCalendar.icsUrl || !personalCalendar.accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'Add the iCalendar feed settings in the local environment first.' })); return }
        if (!hasValidAccessCode(req, personalCalendar.accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The personal calendar access code is incorrect.' })); return }
        try {
          const url = new URL(req.url, 'http://localhost')
          const from = url.searchParams.get('from') || ''
          const to = url.searchParams.get('to') || ''
          if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Choose a valid calendar date range.' })); return }
          const start = new Date(`${from}T00:00:00`)
          const end = new Date(`${to}T00:00:00`)
          end.setDate(end.getDate() + 1)
          if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start || end - start > 32 * 24 * 60 * 60 * 1000) { res.statusCode = 400; res.end(JSON.stringify({ error: 'The calendar view can cover up to 31 days.' })); return }
          const ics = await fetchIcloudCalendarFeed(personalCalendar.icsUrl)
          const events = parseIcloudCalendarEvents(ics, from, to)
          res.end(JSON.stringify({ events }))
        } catch {
          res.statusCode = 502
          res.end(JSON.stringify({ error: 'Could not read the iCalendar feed. Check that the iCloud calendar link is current and public.' }))
        }
      })
      server.middlewares.use('/api/servicem8/config', (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        res.end(JSON.stringify({ configured: Boolean(apiKey && accessCode), writesEnabled }))
      })
      server.middlewares.use('/api/servicem8/customers', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const records = await getList('company.json', 'active eq 1', apiKey)
          const customers = records.map(company => ({
            uuid: company.uuid,
            name: company.name || [company.first, company.last].filter(Boolean).join(' ') || 'Customer',
            phone: company.phone || company.mobile || '',
            address: [company.address_street, company.address_city, company.address_state, company.address_postcode, company.address_country].filter(Boolean).join(', ') || company.address || company.billing_address || '',
            postcode: company.address_postcode || ''
          })).sort((a, b) => a.name.localeCompare(b.name))
          res.end(JSON.stringify({ customers }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the request. Check API access to customers.' : 'Could not load ServiceM8 customers.' }))
        }
      })
      server.middlewares.use('/api/servicem8/customer', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'POST') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        if (!writesEnabled) { res.statusCode = 423; res.end(JSON.stringify({ error: 'Live customer changes are turned off until approved.' })); return }
        try {
          const body = await readJson(req)
          const name = String(body.name || '').trim()
          const address = String(body.address || '').trim()
          const postcode = String(body.postcode || '').trim()
          if (!name || name.length > 100 || address.length > 500 || postcode.length > 20) {
            res.statusCode = 400; res.end(JSON.stringify({ error: 'Enter a customer name and check the address and postcode lengths.' })); return
          }
          const fullAddress = [address, postcode].filter(Boolean).join(', ')
          const payload = { name }
          if (fullAddress) payload.address = fullAddress
          if (address) payload.address_street = address
          if (postcode) payload.address_postcode = postcode
          const created = await postServiceM8('company.json', payload, apiKey)
          if (!isUuid(created.uuid)) throw new Error('ServiceM8 may have created this customer but did not return its reference. Check ServiceM8 before trying again.')
          res.end(JSON.stringify({ customer: { uuid: created.uuid, name, address: fullAddress, postcode, phone: '' } }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected customer creation. Check the API key and customer access.' : error.message || 'Could not create the ServiceM8 customer.' }))
        }
      })
      server.middlewares.use('/api/servicem8/booking', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'POST') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        if (!writesEnabled) { res.statusCode = 423; res.end(JSON.stringify({ error: 'Live booking changes are turned off until approved.' })); return }
        let createdJobUuid = null
        try {
          const body = await readJson(req)
          const { mode, jobUuid, companyUuid, title, notes, address, date, start, duration, staffIds, scheduleNow = true, activityIds = [] } = body
          if (!['create', 'update'].includes(mode) || typeof title !== 'string' || !title.trim() || typeof address !== 'string' || !address.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Array.isArray(staffIds) || new Set(staffIds).size !== staffIds.length || !staffIds.every(isUuid) || (scheduleNow && (!staffIds.length || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start || '') || !Number.isInteger(duration) || duration < 15 || duration > 720))) {
            res.statusCode = 400; res.end(JSON.stringify({ error: scheduleNow ? 'Complete the customer, job description, address, date, time, duration, and at least one staff member.' : 'Complete the customer, job description, address, and job date.' })); return
          }
          if (!isUuid(companyUuid)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Choose an active ServiceM8 customer.' })); return }
          const companies = await getList(`company/${encodeURIComponent(companyUuid)}.json`, null, apiKey)
          const company = companies[0]
          if (!company || String(company.active) === '0') { res.statusCode = 400; res.end(JSON.stringify({ error: 'Choose an active ServiceM8 customer.' })); return }
          const activeStaff = await getList('staff.json', 'active eq 1', apiKey)
          const activeStaffIds = new Set(activeStaff.map(person => person.uuid))
          if (staffIds.some(id => !activeStaffIds.has(id))) { res.statusCode = 400; res.end(JSON.stringify({ error: 'One or more selected staff members are no longer active.' })); return }
          let startDate, endDate
          if (scheduleNow) {
            startDate = `${date} ${start}:00`
            const [hour, minute] = start.split(':').map(Number)
            const endTotal = hour * 60 + minute + duration
            const endDay = new Date(`${date}T00:00:00Z`)
            endDay.setUTCDate(endDay.getUTCDate() + Math.floor(endTotal / 1440))
            endDate = `${endDay.toISOString().slice(0, 10)} ${String(Math.floor(endTotal % 1440 / 60)).padStart(2, '0')}:${String(endTotal % 60).padStart(2, '0')}:00`
          }
          let savedJobUuid = jobUuid
          if (mode === 'create') {
            if (jobUuid) { res.statusCode = 400; res.end(JSON.stringify({ error: 'A new booking cannot include an existing job reference.' })); return }
            const created = await postServiceM8('job.json', { company_uuid: companyUuid, status: 'Work Order', date, job_description: [title.trim(), String(notes || '').trim()].filter(Boolean).join('\n\n'), job_address: address.trim() }, apiKey)
            savedJobUuid = created.uuid
            if (!isUuid(savedJobUuid)) throw new Error('ServiceM8 created the job but did not return its reference.')
            createdJobUuid = savedJobUuid
            if (scheduleNow) await Promise.all(staffIds.map(staffUuid => postServiceM8('jobactivity.json', { job_uuid: savedJobUuid, staff_uuid: staffUuid, start_date: startDate, end_date: endDate, activity_was_scheduled: '1', activity_was_recorded: '0' }, apiKey)))
          } else {
            if (!isUuid(jobUuid) || !Array.isArray(activityIds) || !activityIds.every(item => isUuid(item.uuid) && isUuid(item.staffUuid))) { res.statusCode = 400; res.end(JSON.stringify({ error: 'The selected schedule booking is missing its ServiceM8 activity reference.' })); return }
            const liveJob = (await getList(`job/${encodeURIComponent(jobUuid)}.json`, null, apiKey))[0]
            if (!liveJob || String(liveJob.active) === '0' || liveJob.company_uuid !== companyUuid) { res.statusCode = 404; res.end(JSON.stringify({ error: 'The ServiceM8 job could not be confirmed.' })); return }
            const currentActivities = await getList('jobactivity.json', `active eq 1 and job_uuid eq '${jobUuid}'`, apiKey)
            const selectedIds = new Set(activityIds.map(item => item.uuid))
            const selectedActivities = currentActivities.filter(activity => selectedIds.has(activity.uuid) && String(activity.activity_was_scheduled) === '1')
            if (selectedActivities.length !== activityIds.length || selectedActivities.some(activity => !activityIds.some(item => item.uuid === activity.uuid && item.staffUuid === activity.staff_uuid))) { res.statusCode = 409; res.end(JSON.stringify({ error: 'The booking changed in ServiceM8. Refresh the schedule and try again.' })); return }
            await postServiceM8(`job/${encodeURIComponent(jobUuid)}.json`, { job_description: [title.trim(), String(notes || '').trim()].filter(Boolean).join('\n\n'), job_address: address.trim() }, apiKey)
            const activitiesByStaff = new Map(selectedActivities.map(activity => [activity.staff_uuid, activity]))
            const operations = []
            for (const [staffUuid, activity] of activitiesByStaff) {
              if (scheduleNow && staffIds.includes(staffUuid)) operations.push(postServiceM8(`jobactivity/${encodeURIComponent(activity.uuid)}.json`, { staff_uuid: staffUuid, start_date: startDate, end_date: endDate, activity_was_scheduled: '1', activity_was_recorded: '0' }, apiKey))
              else operations.push(deleteServiceM8(`jobactivity/${encodeURIComponent(activity.uuid)}.json`, apiKey))
            }
            if (scheduleNow) for (const staffUuid of staffIds) if (!activitiesByStaff.has(staffUuid)) operations.push(postServiceM8('jobactivity.json', { job_uuid: jobUuid, staff_uuid: staffUuid, start_date: startDate, end_date: endDate, activity_was_scheduled: '1', activity_was_recorded: '0' }, apiKey))
            await Promise.all(operations)
          }
          res.end(JSON.stringify({ ok: true, jobUuid: savedJobUuid }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the change. Check API permissions for jobs and schedule.' : error.message || 'Could not save the ServiceM8 booking. Some earlier changes may already have been applied.', createdJobUuid }))
        }
      })
      server.middlewares.use('/api/servicem8/job-note', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        const suppliedCode = String(req.headers['x-scheduler-access-code'] || '')
        const expected = Buffer.from(accessCode)
        const supplied = Buffer.from(suppliedCode)
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const jobUuid = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.replace(/^\//, ''))
          if (!/^[0-9a-f-]{36}$/i.test(jobUuid)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'A valid job reference is required.' })); return }
          const records = await getList('note.json', `active eq 1 and related_object eq 'job' and related_object_uuid eq '${jobUuid}'`, apiKey)
          const notes = records.filter(item => item.note && item.create_date).sort((a, b) => String(b.create_date).localeCompare(String(a.create_date))).map(item => ({ note: item.note, createDate: item.create_date, authorStaffUuid: item.created_by_staff_uuid || item.edit_by_staff_uuid || null }))
          res.end(JSON.stringify({ notes }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the request. Check API key access to job notes.' : 'Could not load the latest ServiceM8 job note.' }))
        }
      })
      server.middlewares.use('/api/servicem8/job-photos', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const jobUuid = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.replace(/^\//, ''))
          if (!isUuid(jobUuid)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'A valid job reference is required.' })); return }
          const records = await getList('attachment.json', `active eq 1 and related_object_uuid eq '${jobUuid}'`, apiKey)
          const photos = records.filter(item => String(item.related_object || '').toLowerCase() === 'job' && item.related_object_uuid === jobUuid && isImageAttachment(item)).sort((a, b) => String(b.timestamp || b.edit_date || '').localeCompare(String(a.timestamp || a.edit_date || ''))).map(item => ({
            uuid: item.uuid,
            name: item.attachment_name || 'Job photo',
            timestamp: item.timestamp || item.edit_date || null,
            authorStaffUuid: item.created_by_staff_uuid || null,
            fileType: attachmentFileType(item)
          }))
          res.end(JSON.stringify({ photos }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the request. Check API key access to job photos.' : 'Could not load the ServiceM8 job photos.' }))
        }
      })
      server.middlewares.use('/api/servicem8/job-files', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const jobUuid = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.replace(/^\//, ''))
          if (!isUuid(jobUuid)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'A valid job reference is required.' })); return }
          const records = await getList('attachment.json', `active eq 1 and related_object_uuid eq '${jobUuid}'`, apiKey)
          const files = records.filter(item => String(item.related_object || '').toLowerCase() === 'job' && item.related_object_uuid === jobUuid && !isImageAttachment(item)).sort((a, b) => String(b.timestamp || b.edit_date || '').localeCompare(String(a.timestamp || a.edit_date || ''))).map(item => ({
            uuid: item.uuid,
            name: item.attachment_name || 'Job attachment',
            timestamp: item.timestamp || item.edit_date || null,
            authorStaffUuid: item.created_by_staff_uuid || null,
            fileType: String(item.file_type || '')
          }))
          res.end(JSON.stringify({ files }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the request. Check API key access to job attachments.' : 'Could not load job attachments.' }))
        }
      })
      server.middlewares.use('/api/servicem8/job-costings', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const jobUuid = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.replace(/^\//, ''))
          if (!isUuid(jobUuid)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'A valid job reference is required.' })); return }
          const [activities, staffRecords, jobRecords, attachmentRecords] = await Promise.all([
            getList('jobactivity.json', `job_uuid eq '${jobUuid}'`, apiKey),
            getList('staff.json', null, apiKey),
            getList('job.json', `uuid eq '${jobUuid}'`, apiKey),
            getList('attachment.json', `active eq 1 and related_object_uuid eq '${jobUuid}'`, apiKey)
          ])
          const staffById = new Map(staffRecords.map(person => [person.uuid, [person.first, person.last].filter(Boolean).join(' ') || 'Staff member']))
          const minutesByStaff = new Map()
          const visits = activities.filter(activity => String(activity.activity_was_recorded) === '1' && activity.staff_uuid && typeof activity.start_date === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(activity.start_date)).map(activity => {
            const start = Date.parse(`${activity.start_date.replace(' ', 'T')}Z`)
            const validEnd = typeof activity.end_date === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(activity.end_date)
            const end = validEnd ? Date.parse(`${activity.end_date.replace(' ', 'T')}Z`) : Number.NaN
            return {
              id: activity.uuid || `${activity.staff_uuid}-${activity.start_date}`,
              staffUuid: activity.staff_uuid,
              staffName: staffById.get(activity.staff_uuid) || 'Former staff member',
              startDate: activity.start_date,
              endDate: validEnd ? activity.end_date : null,
              minutes: Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.round((end - start) / 60000) : null
            }
          }).sort((a, b) => b.startDate.localeCompare(a.startDate))
          for (const activity of activities) {
            if (String(activity.activity_was_recorded) !== '1' || !activity.staff_uuid || typeof activity.start_date !== 'string' || typeof activity.end_date !== 'string') continue
            if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(activity.start_date) || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(activity.end_date)) continue
            const start = Date.parse(`${activity.start_date.replace(' ', 'T')}Z`)
            const end = Date.parse(`${activity.end_date.replace(' ', 'T')}Z`)
            if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
            const minutes = Math.round((end - start) / 60000)
            minutesByStaff.set(activity.staff_uuid, (minutesByStaff.get(activity.staff_uuid) || 0) + minutes)
          }
          const rows = [...minutesByStaff.entries()].map(([staffUuid, minutes]) => ({ staffUuid, staffName: staffById.get(staffUuid) || 'Former staff member', minutes })).sort((a, b) => b.minutes - a.minutes)
          const jobNumber = String(jobRecords[0]?.generated_job_id || '')
          const invoiceCandidates = attachmentRecords.filter(item => String(item.related_object || '').toLowerCase() === 'job' && item.related_object_uuid === jobUuid && String(item.file_type || '').toLowerCase() === '.pdf')
          const supplierInvoices = (await mapLimit(invoiceCandidates, 2, async item => {
            const fromMetadata = parseSupplierInvoiceAttachment(item)
            const fromPdf = await extractSupplierInvoiceFromPdf(item, jobNumber, apiKey)
            if (!fromMetadata) return fromPdf
            if (!fromPdf) return fromMetadata
            return {
              ...fromMetadata,
              ...fromPdf,
              supplier: fromMetadata.supplier || fromPdf.supplier,
              invoiceNumber: fromMetadata.invoiceNumber || fromPdf.invoiceNumber,
              netAmount: fromPdf.netAmount || fromMetadata.netAmount,
              vatAmount: fromPdf.vatAmount || fromMetadata.vatAmount,
              invoiceTotal: fromPdf.invoiceTotal || fromMetadata.invoiceTotal,
              amountDue: fromPdf.invoiceTotal || fromPdf.amountDue || fromMetadata.invoiceTotal || fromMetadata.amountDue,
              vatStatus: fromPdf.vatStatus !== 'unknown' ? fromPdf.vatStatus : fromMetadata.vatStatus || 'unknown'
            }
          })).filter(Boolean).sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
          const rawQuotedPrice = jobRecords[0]?.total_invoice_amount
          const quotedPrice = rawQuotedPrice !== undefined && rawQuotedPrice !== null && String(rawQuotedPrice).trim() !== '' ? String(rawQuotedPrice) : null
          res.end(JSON.stringify({ rows, visits, supplierInvoices, quotedPrice }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the request. Check API key access to recorded schedule entries.' : 'Could not load recorded job hours.' }))
        }
      })
      server.middlewares.use('/api/servicem8/job-bookings', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const jobUuid = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.replace(/^\//, ''))
          if (!isUuid(jobUuid)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'A valid job reference is required.' })); return }
          const records = await getList('jobactivity.json', `active eq 1 and job_uuid eq '${jobUuid}' and activity_was_scheduled eq '1'`, apiKey)
          const scheduled = records.filter(item => String(item.activity_was_scheduled) === '1' && item.start_date && item.end_date)
          const bySlot = new Map()
          for (const activity of scheduled) {
            const key = `${activity.start_date}|${activity.end_date}`
            if (!bySlot.has(key)) {
              const start = new Date(activity.start_date.replace(' ', 'T'))
              const end = new Date(activity.end_date.replace(' ', 'T'))
              bySlot.set(key, {
                id: `${jobUuid}-${activity.start_date.replace(/[^0-9]/g, '').slice(0, 12)}`,
                date: activity.start_date.slice(0, 10),
                start: activity.start_date.slice(11, 16),
                duration: Math.max(15, Math.round((end.getTime() - start.getTime()) / 60000)),
                staffIds: [],
                activityIds: []
              })
            }
            const booking = bySlot.get(key)
            if (activity.staff_uuid && !booking.staffIds.includes(activity.staff_uuid)) booking.staffIds.push(activity.staff_uuid)
            if (activity.uuid && activity.staff_uuid) booking.activityIds.push({ uuid: activity.uuid, staffUuid: activity.staff_uuid })
          }
          const bookings = [...bySlot.values()].sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
          res.end(JSON.stringify({ bookings }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected the request. Check API key access to schedule entries.' : 'Could not load upcoming ServiceM8 bookings.' }))
        }
      })
      server.middlewares.use('/api/servicem8/job-file', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        if (req.method !== 'GET') { res.statusCode = 405; res.end('Method not allowed'); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end('The local connection is not configured.'); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end('The local access code is incorrect.'); return }
        try {
          const [jobUuid, fileUuid] = new URL(req.url, 'http://localhost').pathname.replace(/^\//, '').split('/').map(decodeURIComponent)
          if (!isUuid(jobUuid) || !isUuid(fileUuid)) { res.statusCode = 400; res.end('A valid job and file reference are required.'); return }
          const attachment = (await getList(`dboattachment/${encodeURIComponent(fileUuid)}.json`, null, apiKey))[0]
          if (!attachment || String(attachment.related_object || '').toLowerCase() !== 'job' || attachment.related_object_uuid !== jobUuid || isImageAttachment(attachment)) { res.statusCode = 404; res.end('File not found for this job.'); return }
          const fileResponse = await fetch(`${API_ROOT}/attachment/${encodeURIComponent(fileUuid)}.file`, { headers: { 'X-API-Key': apiKey }, redirect: 'manual' })
          if (fileResponse.status !== 302 && fileResponse.status !== 301) { res.statusCode = fileResponse.status; res.end('Could not retrieve the ServiceM8 file.'); return }
          const location = fileResponse.headers.get('location')
          if (!location) { res.statusCode = 502; res.end('ServiceM8 did not provide the file location.'); return }
          const storageUrl = new URL(location)
          if (storageUrl.protocol !== 'https:') { res.statusCode = 502; res.end('ServiceM8 returned an invalid file location.'); return }
          const storageResponse = await fetch(storageUrl)
          if (!storageResponse.ok || !storageResponse.body) { res.statusCode = 502; res.end('Could not retrieve the stored file.'); return }
          const name = String(attachment.attachment_name || 'job-attachment').replace(/[\r\n\\"]+/g, '_')
          res.statusCode = 200
          res.setHeader('Content-Type', safeAttachmentMime(attachment.file_type, storageResponse.headers.get('content-type')))
          res.setHeader('Content-Disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`)
          if (storageResponse.headers.get('content-length')) res.setHeader('Content-Length', storageResponse.headers.get('content-length'))
          for await (const chunk of storageResponse.body) res.write(chunk)
          res.end()
        } catch {
          if (!res.headersSent) res.statusCode = 502
          res.end('Could not load the ServiceM8 file.')
        }
      })
      server.middlewares.use('/api/servicem8/job-photo', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        if (req.method !== 'GET') { res.statusCode = 405; res.end('Method not allowed'); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end('The local connection is not configured.'); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end('The local access code is incorrect.'); return }
        try {
          const [jobUuid, photoUuid] = new URL(req.url, 'http://localhost').pathname.replace(/^\//, '').split('/').map(decodeURIComponent)
          if (!isUuid(jobUuid) || !isUuid(photoUuid)) { res.statusCode = 400; res.end('A valid job and photo reference are required.'); return }
          const attachment = (await getList(`dboattachment/${encodeURIComponent(photoUuid)}.json`, null, apiKey))[0]
          if (!attachment || String(attachment.related_object || '').toLowerCase() !== 'job' || attachment.related_object_uuid !== jobUuid || !isImageAttachment(attachment)) { res.statusCode = 404; res.end('Photo not found for this job.'); return }
          const fileResponse = await fetch(`${API_ROOT}/attachment/${encodeURIComponent(photoUuid)}.file`, { headers: { 'X-API-Key': apiKey }, redirect: 'manual' })
          if (fileResponse.status !== 302 && fileResponse.status !== 301) { res.statusCode = fileResponse.status; res.end('Could not retrieve the ServiceM8 photo.'); return }
          const location = fileResponse.headers.get('location')
          if (!location) { res.statusCode = 502; res.end('ServiceM8 did not provide the photo location.'); return }
          const storageUrl = new URL(location)
          if (storageUrl.protocol !== 'https:') { res.statusCode = 502; res.end('ServiceM8 returned an invalid photo location.'); return }
          const storageResponse = await fetch(storageUrl)
          if (!storageResponse.ok || !storageResponse.body) { res.statusCode = 502; res.end('Could not retrieve the stored photo.'); return }
          res.statusCode = 200
          const storageType = storageResponse.headers.get('content-type') || ''
          res.setHeader('Content-Type', storageType.startsWith('image/') && storageType !== 'image/svg+xml' ? storageType : imageContentType(attachmentFileType(attachment)))
          if (storageResponse.headers.get('content-length')) res.setHeader('Content-Length', storageResponse.headers.get('content-length'))
          for await (const chunk of storageResponse.body) res.write(chunk)
          res.end()
        } catch {
          if (!res.headersSent) res.statusCode = 502
          res.end('Could not load the ServiceM8 photo.')
        }
      })
      server.middlewares.use('/api/servicem8/job-visits', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const activities = await getAllPages('jobactivity.json', "active eq 1 and activity_was_recorded eq '1'", apiKey)
          const latestVisitByJob = new Map()
          for (const activity of activities) {
            if (!activity.job_uuid || typeof activity.start_date !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(activity.start_date)) continue
            const previous = latestVisitByJob.get(activity.job_uuid)
            if (!previous || activity.start_date > previous) latestVisitByJob.set(activity.job_uuid, activity.start_date)
          }
          res.end(JSON.stringify({ lastVisitedDates: Object.fromEntries(latestVisitByJob) }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          res.end(JSON.stringify({ error: status === 401 || status === 403 ? 'ServiceM8 rejected access to recorded visits. Check the API key permissions.' : 'Could not load recorded visit dates.' }))
        }
      })
      server.middlewares.use('/api/servicem8/timesheet', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The ServiceM8 connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The access code is incorrect.' })); return }
        try {
          const parsed = new URL(req.url, 'http://localhost')
          const from = parsed.searchParams.get('from') || ''
          const to = parsed.searchParams.get('to') || ''
          if (!isValidDateKey(from) || !isValidDateKey(to) || from > to) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Choose a valid timesheet date range.' })); return }
          const rangeStart = Date.parse(`${from}T00:00:00Z`)
          const rangeEnd = Date.parse(`${addDateKeyDays(to, 1)}T00:00:00Z`)
          if (rangeEnd - rangeStart > 366 * 86400000) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Choose a date range of one year or less.' })); return }
          const scanFrom = addDateKeyDays(from, -1)
          const scanTo = addDateKeyDays(to, 1)
          const eventFilter = `active eq 1 and timestamp gt '${scanFrom} 00:00:00' and timestamp lt '${scanTo} 23:59:59'`
          const [events, staffRecords] = await Promise.all([
            getAllPages('stafftimeevent.json', eventFilter, apiKey),
            getList('staff.json', null, apiKey)
          ])
          const staffByUuid = new Map(staffRecords.filter(person => person.uuid).map(person => [person.uuid, person]))
          const eventsByStaff = new Map()
          for (const event of events) {
            if (!event.staff_uuid || !/^(CLOCK_ON|CLOCK_OFF|LUNCH_START|LUNCH_END)$/.test(String(event.event_name)) || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(event.timestamp || ''))) continue
            if (!eventsByStaff.has(event.staff_uuid)) eventsByStaff.set(event.staff_uuid, [])
            eventsByStaff.get(event.staff_uuid).push(event)
          }
          const summaries = []
          const staffUuids = new Set([...staffRecords.filter(person => String(person.active) === '1').map(person => person.uuid), ...eventsByStaff.keys()])
          for (const staffUuid of staffUuids) {
            const person = staffByUuid.get(staffUuid) || {}
            const name = [person.first, person.last].filter(Boolean).join(' ') || person.name || 'Staff member'
            const staffEvents = (eventsByStaff.get(staffUuid) || []).sort((a, b) => a.timestamp.localeCompare(b.timestamp))
            const shifts = []
            let shift = null
            for (const event of staffEvents) {
              if (event.event_name === 'CLOCK_ON') {
                if (!shift) shift = { start: event.timestamp, breaks: [] }
              } else if (event.event_name === 'LUNCH_START' && shift && !shift.lunchStart) {
                shift.lunchStart = event.timestamp
              } else if (event.event_name === 'LUNCH_END' && shift?.lunchStart) {
                shift.breaks.push({ start: shift.lunchStart, end: event.timestamp })
                shift.lunchStart = null
              } else if (event.event_name === 'CLOCK_OFF' && shift) {
                if (shift.lunchStart) shift.breaks.push({ start: shift.lunchStart, end: event.timestamp })
                shifts.push({ ...shift, end: event.timestamp })
                shift = null
              }
            }
            let workedMilliseconds = 0
            let breakMilliseconds = 0
            let shiftCount = 0
            const workedByDate = new Map()
            const addIntervalByDate = (start, end, sign) => {
              let cursor = start
              while (cursor < end) {
                const date = new Date(cursor).toISOString().slice(0, 10)
                const nextDay = Date.parse(`${addDateKeyDays(date, 1)}T00:00:00Z`)
                const intervalEnd = Math.min(end, nextDay)
                workedByDate.set(date, (workedByDate.get(date) || 0) + sign * (intervalEnd - cursor))
                cursor = intervalEnd
              }
            }
            for (const item of shifts) {
              const start = Date.parse(`${item.start.replace(' ', 'T')}Z`)
              const end = Date.parse(`${item.end.replace(' ', 'T')}Z`)
              if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
              const clippedStart = Math.max(start, rangeStart)
              const clippedEnd = Math.min(end, rangeEnd)
              if (clippedEnd <= clippedStart) continue
              shiftCount += 1
              addIntervalByDate(clippedStart, clippedEnd, 1)
              let shiftBreakMilliseconds = 0
              for (const pause of item.breaks) {
                const pauseStart = Date.parse(`${pause.start.replace(' ', 'T')}Z`)
                const pauseEnd = Date.parse(`${pause.end.replace(' ', 'T')}Z`)
                if (Number.isFinite(pauseStart) && Number.isFinite(pauseEnd) && pauseEnd > pauseStart) {
                  const clippedBreakStart = Math.max(pauseStart, clippedStart)
                  const clippedBreakEnd = Math.min(pauseEnd, clippedEnd)
                  if (clippedBreakEnd > clippedBreakStart) {
                    shiftBreakMilliseconds += clippedBreakEnd - clippedBreakStart
                    addIntervalByDate(clippedBreakStart, clippedBreakEnd, -1)
                  }
                }
              }
              breakMilliseconds += shiftBreakMilliseconds
              workedMilliseconds += Math.max(0, clippedEnd - clippedStart - shiftBreakMilliseconds)
            }
            const dailyMinutes = Object.fromEntries([...workedByDate.entries()].filter(([, value]) => value > 0).sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => [date, Math.round(value / 60000)]))
            summaries.push({ staffUuid, staffName: name, shifts: shiftCount, workedMinutes: Math.round(workedMilliseconds / 60000), breakMinutes: Math.round(breakMilliseconds / 60000), dailyMinutes })
          }
          summaries.sort((a, b) => a.staffName.localeCompare(b.staffName, 'en-GB'))
          res.end(JSON.stringify({ from, to, staff: summaries }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          const message = status === 401 || status === 403
            ? `ServiceM8 denied access to staff time events (HTTP ${status}). Check that the API key has read access to timesheets.`
            : status === 429
              ? 'ServiceM8 is temporarily limiting timesheet requests. Wait a moment and try again.'
              : 'Could not load ServiceM8 timesheet events.'
          res.end(JSON.stringify({ error: message }))
        }
      })
      server.middlewares.use('/api/servicem8/jobs', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        if (!hasValidAccessCode(req, accessCode)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const parsed = new URL(req.url, 'http://localhost')
          const cursor = parsed.searchParams.get('cursor') || '-1'
          if (cursor !== 'latest' && cursor !== '-1' && !isUuid(cursor)) { res.statusCode = 400; res.end(JSON.stringify({ error: 'The job list cursor is invalid.' })); return }
          const [jobPage, companies] = await Promise.all([
            cursor === 'latest'
              // generated_job_id is a string in ServiceM8, so sorting it directly
              // puts SM999 ahead of SM4800. Use edit_date to select the newest
              // records, then the client ranks the resulting job numbers numerically.
              ? getServiceM8Top('job.json', 'active eq 1', apiKey, 100, 'edit_date desc').then(page=>({...page,nextCursor:page.records.length<100?null:'-1'}))
              : getServiceM8Page('job.json', 'active eq 1', apiKey, cursor, 100),
            getActiveCompanies()
          ])
          const companiesById = new Map(companies.filter(Boolean).map(company => [company.uuid, company]))
          const jobs = jobPage.records.map(job => {
            const company = companiesById.get(job.company_uuid) || {}
            const description = String(job.job_description || '')
            const [title, ...notes] = description.split('\n')
            const jobDate = isValidDateKey(job.date) ? job.date : (typeof job.edit_date === 'string' && isValidDateKey(job.edit_date.slice(0, 10)) ? job.edit_date.slice(0, 10) : '1970-01-01')
            return {
              id: job.uuid,
              serviceM8JobUuid: job.uuid,
              companyUuid: job.company_uuid,
              jobNumber: String(job.generated_job_id || ''),
              title: (title || 'ServiceM8 job').slice(0, 120),
              customer: company.name || [company.first, company.last].filter(Boolean).join(' ') || 'Customer',
              address: job.job_address || '',
              postcode: job.geo_postcode || '',
              staffIds: [],
              activityIds: [],
              date: jobDate,
              start: '',
              duration: 0,
              status: job.status || 'Work Order',
              notes: notes.join('\n').trim(),
              phone: company.phone || company.mobile || '',
              color: '#dcebe2',
              isUnscheduled: true,
              jobDate: isValidDateKey(job.date) ? job.date : null,
              lastVisitedDate: null
            }
          })
          res.end(JSON.stringify({ jobs, nextCursor: jobPage.nextCursor }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          const resource = error?.serviceM8Resource || 'job data'
          const apiError = status === 401
            ? 'ServiceM8 did not accept the API key (HTTP 401). Check that it belongs to this account and is current.'
            : status === 403
              ? `ServiceM8 blocked access to ${resource} (HTTP 403). Check the API key’s access level.`
              : 'Could not load the ServiceM8 jobs list.'
          res.end(JSON.stringify({ error: apiError }))
        }
      })
      server.middlewares.use('/api/servicem8/schedule', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return }
        if (!apiKey || !accessCode) { res.statusCode = 503; res.end(JSON.stringify({ error: 'The local connection is not configured.' })); return }
        const suppliedCode = String(req.headers['x-scheduler-access-code'] || '')
        const expected = Buffer.from(accessCode)
        const supplied = Buffer.from(suppliedCode)
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'The local access code is incorrect.' })); return }
        try {
          const parsed = new URL(req.url, 'http://localhost')
          const from = parsed.searchParams.get('from')
          const to = parsed.searchParams.get('to')
          if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '') || from > to) {
            res.statusCode = 400; res.end(JSON.stringify({ error: 'A valid date range is required.' })); return
          }
          const activityFilter = `activity_was_scheduled eq '1' and start_date gt '${from} 00:00:00' and start_date lt '${to} 23:59:59'`
          const [activities, staffRecords] = await Promise.all([
            getList('jobactivity.json', activityFilter, apiKey),
            getList('staff.json', 'active eq 1', apiKey)
          ])
          const scheduled = activities.filter(a => {
            const wasScheduled = String(a.activity_was_scheduled) === '1'
            const isActive = String(a.active) === '1'
            const wasRecorded = String(a.activity_was_recorded) === '1'
            if (!wasScheduled || (!isActive && !wasRecorded) || typeof a.start_date !== 'string' || typeof a.end_date !== 'string') return false
            const start = new Date(a.start_date.replace(' ', 'T'))
            const end = new Date(a.end_date.replace(' ', 'T'))
            return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(a.start_date) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(a.end_date) && Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end > start
          })
          const jobUuids = [...new Set(scheduled.map(a => a.job_uuid).filter(Boolean))]
          const jobs = await mapLimit(jobUuids, 8, async uuid => (await getList(`job/${encodeURIComponent(uuid)}.json`, null, apiKey))[0]).then(rows => rows.filter(Boolean))
          const lowerDate = new Date(`${from}T00:00:00Z`), upperDate = new Date(`${to}T00:00:00Z`)
          lowerDate.setUTCDate(lowerDate.getUTCDate() - 1); upperDate.setUTCDate(upperDate.getUTCDate() + 1)
          const unscheduledCandidates = await getList('job.json', `active eq 1 and status eq 'Work Order' and date gt '${lowerDate.toISOString().slice(0, 10)}' and date lt '${upperDate.toISOString().slice(0, 10)}'`, apiKey)
          const scheduledJobSet = new Set(jobUuids)
          const unscheduledJobs = await mapLimit(unscheduledCandidates.filter(job => !scheduledJobSet.has(job.uuid)), 8, async job => {
            const jobActivities = await getList('jobactivity.json', `active eq 1 and job_uuid eq '${job.uuid}'`, apiKey)
            return jobActivities.some(activity => String(activity.activity_was_scheduled) === '1') ? null : job
          }).then(rows => rows.filter(Boolean))
          const allJobs = [...jobs, ...unscheduledJobs]
          const companiesById = new Map()
          const companyUuids = [...new Set(allJobs.map(j => j.company_uuid).filter(Boolean))]
          const companies = await mapLimit(companyUuids, 8, async uuid => (await getList(`company/${encodeURIComponent(uuid)}.json`, null, apiKey))[0]).then(rows => rows.filter(Boolean))
          for (const company of companies) companiesById.set(company.uuid, company)
          const jobsById = new Map(jobs.map(job => [job.uuid, job]))
          const staff = staffRecords.filter(person => person.active === 1 || person.active === '1').map(person => ({
            id: person.uuid,
            name: [person.first, person.last].filter(Boolean).join(' ') || 'Staff member',
            role: person.job_title || 'Staff',
            initials: [person.first, person.last].filter(Boolean).map(s => s[0]).join('').toUpperCase() || 'SM',
            color: person.color || '#dcebe2'
          }))
          const bySlot = new Map()
          for (const activity of scheduled) {
            const job = jobsById.get(activity.job_uuid)
            if (!job || !activity.start_date || !activity.end_date) continue
            const key = `${activity.job_uuid}|${activity.start_date}|${activity.end_date}`
            const company = companiesById.get(job.company_uuid) || {}
            if (!bySlot.has(key)) {
              const start = new Date(activity.start_date.replace(' ', 'T'))
              const end = new Date(activity.end_date.replace(' ', 'T'))
              if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) continue
              const duration = Math.max(15, Math.round((end.getTime() - start.getTime()) / 60000))
              const title = (job.job_description || 'ServiceM8 booking').split('\n')[0].slice(0, 90)
              bySlot.set(key, {
                id: `${job.uuid}-${activity.start_date.replace(/[^0-9]/g, '').slice(0, 12)}`,
                serviceM8JobUuid: job.uuid,
                companyUuid: job.company_uuid,
                activityIds: [],
                jobNumber: job.generated_job_id || '',
                title,
                customer: company.name || [company.first, company.last].filter(Boolean).join(' ') || 'Customer',
                address: job.job_address || '',
                postcode: job.geo_postcode || '',
                staffIds: [],
                date: activity.start_date.slice(0, 10),
                start: activity.start_date.slice(11, 16),
                duration,
                status: job.status || 'Confirmed',
                notes: String(job.job_description || '').split('\n').slice(1).join('\n').trim(),
                phone: company.phone || company.mobile || '',
                color: '#dcebe2'
              })
            }
            const item = bySlot.get(key)
            if (activity.staff_uuid && !item.staffIds.includes(activity.staff_uuid)) item.staffIds.push(activity.staff_uuid)
            if (activity.uuid && activity.staff_uuid) item.activityIds.push({ uuid: activity.uuid, staffUuid: activity.staff_uuid })
          }
          for (const job of unscheduledJobs) {
            const company = companiesById.get(job.company_uuid) || {}
            const description = String(job.job_description || '')
            const [title, ...rest] = description.split('\n')
            bySlot.set(`${job.uuid}|unscheduled`, {
              id: job.uuid,
              serviceM8JobUuid: job.uuid,
              companyUuid: job.company_uuid,
              activityIds: [],
              isUnscheduled: true,
              jobNumber: job.generated_job_id || '',
              title: (title || 'ServiceM8 job').slice(0, 90),
              customer: company.name || [company.first, company.last].filter(Boolean).join(' ') || 'Customer',
              address: job.job_address || '',
              postcode: job.geo_postcode || '',
              staffIds: [],
              date: isValidDateKey(job.date) ? job.date : from,
              start: '',
              duration: 0,
              status: job.status || 'Work Order',
              notes: rest.join('\n').trim(),
              phone: company.phone || company.mobile || '',
              color: '#f4e7d4'
            })
          }
          res.end(JSON.stringify({ staff, jobs: [...bySlot.values()] }))
        } catch (error) {
          const status = Number(error?.statusCode) || 502
          res.statusCode = status
          const resource = error?.serviceM8Resource || 'schedule data'
          const apiError = status === 401
            ? 'ServiceM8 did not accept the API key (HTTP 401). Check that it belongs to this account and is current.'
            : status === 403
              ? `ServiceM8 blocked access to ${resource} (HTTP 403). Check the API key’s access level.`
              : 'Could not load the ServiceM8 schedule.'
          res.end(JSON.stringify({ error: apiError }))
        }
      })
    }
  }
}

async function getList(path, filter, apiKey) {
  const url = new URL(`${API_ROOT}/${path}`)
  if (filter) url.searchParams.set('$filter', filter)
  const response = await fetch(url, { headers: { 'X-API-Key': apiKey, Accept: 'application/json' } })
  if (!response.ok) {
    const error = new Error('ServiceM8 request failed')
    error.statusCode = response.status
    error.serviceM8Resource = path.startsWith('jobactivity') ? 'schedule entries' : path.startsWith('staff') ? 'staff records' : path.startsWith('company') ? 'customer records' : path.startsWith('job') ? 'job records' : 'schedule data'
    throw error
  }
  const body = await response.json()
  return Array.isArray(body) ? body : body ? [body] : []
}

async function getAllPages(path, filter, apiKey) {
  const records = []
  let cursor = '-1'
  for (let page = 0; page < 1000; page += 1) {
    const url = new URL(`${API_ROOT}/${path}`)
    if (filter) url.searchParams.set('$filter', filter)
    url.searchParams.set('cursor', cursor)
    const response = await fetch(url, { headers: { 'X-API-Key': apiKey, Accept: 'application/json' } })
    if (!response.ok) {
      const error = new Error('ServiceM8 request failed')
      error.statusCode = response.status
      error.serviceM8Resource = path.startsWith('jobactivity') ? 'recorded schedule entries' : 'job records'
      throw error
    }
    const body = await response.json()
    records.push(...(Array.isArray(body) ? body : body ? [body] : []))
    cursor = response.headers.get('x-next-cursor')
    if (!cursor) return records
  }
  const error = new Error('ServiceM8 returned too many pages.')
  error.statusCode = 502
  error.serviceM8Resource = path.startsWith('jobactivity') ? 'recorded schedule entries' : 'job records'
  throw error
}

async function getServiceM8Page(path, filter, apiKey, cursor, pageSize = 100) {
  const url = new URL(`${API_ROOT}/${path}`)
  if (filter) url.searchParams.set('$filter', filter)
  url.searchParams.set('cursor', cursor)
  url.searchParams.set('$top', String(pageSize))
  const response = await fetch(url, { headers: { 'X-API-Key': apiKey, Accept: 'application/json' } })
  if (!response.ok) {
    const error = new Error('ServiceM8 request failed')
    error.statusCode = response.status
    error.serviceM8Resource = path.startsWith('jobactivity') ? 'recorded schedule entries' : 'job records'
    throw error
  }
  const body = await response.json()
  return { records: Array.isArray(body) ? body : body ? [body] : [], nextCursor: response.headers.get('x-next-cursor') || null }
}

async function getServiceM8Top(path, filter, apiKey, pageSize = 100, sort = '') {
  const url = new URL(`${API_ROOT}/${path}`)
  if (filter) url.searchParams.set('$filter', filter)
  if (sort) url.searchParams.set('$sort', sort)
  url.searchParams.set('$top', String(pageSize))
  const response = await fetch(url, { headers: { 'X-API-Key': apiKey, Accept: 'application/json' } })
  if (!response.ok) {
    const error = new Error('ServiceM8 request failed')
    error.statusCode = response.status
    error.serviceM8Resource = path.startsWith('jobactivity') ? 'recorded schedule entries' : 'job records'
    throw error
  }
  const body = await response.json()
  return { records: Array.isArray(body) ? body : body ? [body] : [] }
}

async function postServiceM8(path, body, apiKey) {
  const response = await fetch(`${API_ROOT}/${path}`, { method: 'POST', headers: { 'X-API-Key': apiKey, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || (result.errorCode !== undefined && Number(result.errorCode) !== 0)) { const error = new Error(result.message || 'ServiceM8 rejected the update.'); error.statusCode = response.ok ? 400 : response.status; throw error }
  return { ...result, uuid: response.headers.get('x-record-uuid') || result.uuid }
}

async function deleteServiceM8(path, apiKey) {
  const response = await fetch(`${API_ROOT}/${path}`, { method: 'DELETE', headers: { 'X-API-Key': apiKey, Accept: 'application/json' } })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) { const error = new Error(result.message || 'ServiceM8 rejected the update.'); error.statusCode = response.status; throw error }
  return result
}

async function readJson(req) {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 100_000) throw new Error('Request is too large.')
  }
  try { return JSON.parse(raw || '{}') } catch { const error = new Error('Request body must be valid JSON.'); error.statusCode = 400; throw error }
}

function hasValidAccessCode(req, accessCode) {
  const expected = Buffer.from(accessCode)
  const supplied = Buffer.from(String(req.headers['x-scheduler-access-code'] || ''))
  return expected.length === supplied.length && timingSafeEqual(expected, supplied)
}

function isUuid(value) { return /^[0-9a-f-]{36}$/i.test(value || '') }
function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
function addDateKeyDays(value, days) {
  const date = new Date(`${value}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

async function extractSupplierInvoiceFromPdf(attachment, jobNumber, apiKey) {
  try {
    const fileResponse = await fetch(`${API_ROOT}/attachment/${encodeURIComponent(attachment.uuid)}.file`, { headers: { 'X-API-Key': apiKey }, redirect: 'manual' })
    if (fileResponse.status !== 301 && fileResponse.status !== 302) return null
    const location = fileResponse.headers.get('location')
    if (!location || new URL(location).protocol !== 'https:') return null
    const storageResponse = await fetch(location)
    if (!storageResponse.ok || !storageResponse.body) return null
    const advertisedSize = Number(storageResponse.headers.get('content-length') || 0)
    if (advertisedSize > 15 * 1024 * 1024) return null
    const bytes = new Uint8Array(await storageResponse.arrayBuffer())
    if (!bytes.length || bytes.length > 15 * 1024 * 1024) return null
    const document = await getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false }).promise
    let text = ''
    for (let pageNumber = 1; pageNumber <= Math.min(document.numPages, 25); pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      text += `${content.items.map(item => 'str' in item ? item.str : '').join(' ')}\n`
    }
    await document.destroy()
    return parseSupplierInvoiceText(attachment, text, jobNumber)
  } catch {
    return null
  }
}

function parseSupplierInvoiceText(attachment, rawText, jobNumber) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim()
  if (!/\binvoice\b/i.test(text)) return null
  const source = `${attachment.attachment_source || ''} ${attachment.class_name || ''} ${attachment.tags || ''}`.toLowerCase()
  const sourceType = String(attachment.attachment_source || '').trim().toLowerCase()
  const appGeneratedQuoteOrInvoice = sourceType === 'quote' || sourceType === 'invoice'
  const hasJobReference = Boolean(jobNumber && text.toLowerCase().includes(String(jobNumber).toLowerCase()))
  if (appGeneratedQuoteOrInvoice || (!hasJobReference && !/supplier|purchase/.test(source))) return null
  const legalNames = [...text.matchAll(/\b([A-Z][A-Za-z0-9&'()., -]{2,70}\b(?:Ltd|Limited|PLC|LLP))\b/g)].map(match => match[1].trim())
  const supplier = text.match(/(?:a trading name of|trading as)\s+([A-Z][A-Za-z0-9&'()., -]{2,70}\b(?:Ltd|Limited|PLC|LLP))/i)?.[1]?.trim()
    || legalNames.reverse().find(name => !/alectrifix/i.test(name))
    || text.match(/(?:supplier|vendor|merchant)\s*[:=-]\s*([A-Z0-9][^,;]{2,60})/i)?.[1]?.trim()
    || null
  const invoiceNumber = attachment.attachment_name || text.match(/invoice\s*(?:no\.?|number|#)\s*[:=]?\s*([A-Z0-9][A-Z0-9-]{1,20}(?:\s*[−–-]\s*[A-Z0-9-]{1,20})?)/i)?.[1]?.trim() || null
  const explicitNet = [...text.matchAll(/(?:goods\s+net|net\s+goods|net\s+(?:amount|total)|sub\s*total|subtotal|total\s*(?:excluding|excl\.?|ex)\s*vat)\s*[:=]?\s*(?:GBP\s*|£\s*)?([\d,]+\.\d{2})/ig)].at(-1)?.[1] || null
  const explicitTotal = [...text.matchAll(/(?:amount\s+due|total\s+due|grand\s+total|invoice\s+total|balance\s+due|document\s+total|total\s+(?:including|inc)\s+vat)\s*[:=]?\s*(?:GBP\s*|£\s*)?([\d,]+\.\d{2})/ig)].at(-1)?.[1] || null
  const totalPosition = text.toUpperCase().lastIndexOf('TOTAL')
  const totalTail = totalPosition >= 0 ? text.slice(totalPosition) : ''
  const totalValues = [...totalTail.matchAll(/(?:£\s*)?([\d,]+\.\d{2})/g)].map(match => match[1])
  const fallbackTotal = totalValues.reduce((largest, value) => Number(value.replace(/,/g, '')) > Number(String(largest || '0').replace(/,/g, '')) ? value : largest, null)
  const invoiceTotal = explicitTotal || fallbackTotal
  const explicitVat = text.match(/(?:vat|v\.?a\.?t\.?|tax)\s+(?:amount|total)\s*[:=]\s*(?:GBP\s*|£\s*)?([\d,]+\.\d{2})/i)?.[1]
    || text.match(/(?:vat|v\.?a\.?t\.?|tax)\s*[:=]\s*(?:GBP\s*|£\s*)?([\d,]+\.\d{2})/i)?.[1]
    || null
  const asNumber = value => value ? Number(String(value).replace(/,/g, '')) : Number.NaN
  const exclusiveVatTerms = /(?:\bex\s*vat\b|\bexcluding\s+vat\b|\bexclusive\s+of\s+vat\b|\bvat\s+(?:excluded|exclusive|to be added)\b|\bplus\s+vat\b)/i.test(text)
  let vatAmount = explicitVat
  if (!vatAmount && explicitNet && invoiceTotal && /\bvat\b|v\.?a\.?t\.?/i.test(text)) {
    const difference = asNumber(invoiceTotal) - asNumber(explicitNet)
    if (difference > 0) vatAmount = difference.toFixed(2)
  }
  let netAmount = explicitNet
  if (!netAmount && vatAmount && invoiceTotal && asNumber(invoiceTotal) > asNumber(vatAmount)) {
    netAmount = (asNumber(invoiceTotal) - asNumber(vatAmount)).toFixed(2)
  }
  if (!netAmount && exclusiveVatTerms) netAmount = invoiceTotal
  const vatStatus = vatAmount && asNumber(vatAmount) > 0 ? 'included' : exclusiveVatTerms ? 'exclusive' : 'unknown'
  if (!supplier && !invoiceTotal && !netAmount) return null
  return {
    uuid: attachment.uuid,
    supplier,
    amountDue: invoiceTotal || null,
    netAmount,
    vatAmount,
    invoiceTotal: invoiceTotal || null,
    vatStatus,
    invoiceNumber,
    timestamp: attachment.timestamp || attachment.edit_date || null,
    name: attachment.attachment_name || 'Supplier invoice'
  }
}

function parseSupplierInvoiceAttachment(attachment) {
  const rawInfo = attachment.extracted_info || attachment.metadata || ''
  let info = rawInfo
  if (typeof rawInfo === 'string') {
    try { info = JSON.parse(rawInfo) } catch { info = rawInfo }
  }
  const fields = []
  const collect = (value, key = '') => {
    if (value && typeof value === 'object') {
      for (const [childKey, childValue] of Object.entries(value)) collect(childValue, key ? `${key}.${childKey}` : childKey)
    } else if (value !== null && value !== undefined && String(value).trim()) fields.push([String(key).toLowerCase().replace(/[^a-z0-9]/g, ''), String(value).trim()])
  }
  collect(info)
  const byKeys = keys => fields.find(([key]) => keys.some(candidate => key === candidate || key.endsWith(candidate)))?.[1] || null
  const textInfo = typeof info === 'string' ? info : ''
  const fromText = pattern => textInfo.match(pattern)?.[1]?.trim() || null
  const supplier = byKeys(['supplier', 'suppliername', 'vendor', 'vendorname', 'merchant']) || fromText(/(?:supplier|vendor|merchant)\s*[:=-]\s*([^\n;,]+)/i)
  const netAmount = byKeys(['goodsnet', 'netamount', 'nettotal', 'subtotalexvat', 'subtotal', 'totalexvat', 'amountbeforetax']) || fromText(/(?:goods\s+net|net\s+(?:amount|total)|sub\s*total|subtotal|total\s+ex\s*vat)\s*[:=-]?\s*([£$€]?\s*[\d,]+\.\d{2})/i)
  const vatAmount = byKeys(['vatamount', 'totalvat', 'taxamount', 'totaltax']) || fromText(/(?:vat|tax)\s*(?:amount|total)?\s*[:=-]\s*([£$€]?\s*[\d,]+\.\d{2})/i)
  const invoiceTotal = byKeys(['amountdue', 'totaldue', 'invoicetotal', 'totalamountdue', 'grandtotal', 'documenttotal', 'totalincludingvat', 'totalincvat']) || fromText(/(?:amount\s*due|total\s*due|invoice\s*total|grand\s*total|document\s*total)\s*[:=-]\s*([£$€]?\s*[\d,]+(?:\.\d{1,2})?)/i)
  const invoiceNumber = byKeys(['invoicenumber', 'invoiceno', 'invoiceid', 'reference']) || fromText(/invoice\s*(?:number|no\.?|#)\s*[:=-]\s*([^\n;,]+)/i)
  const source = `${attachment.attachment_source || ''} ${attachment.class_name || ''} ${attachment.tags || ''}`.toLowerCase()
  if (!/supplier|purchase/.test(source) && !supplier) return null
  const exclusive = /(?:\bex\s*vat\b|\bexcluding\s+vat\b|\bexclusive\s+of\s+vat\b|\bvat\s+(?:excluded|exclusive|to be added)\b|\bplus\s+vat\b)/i.test(textInfo)
  const vatStatus = vatAmount && Number(vatAmount.replace(/[^0-9.-]/g, '')) > 0 ? 'included' : exclusive ? 'exclusive' : 'unknown'
  const effectiveNet = netAmount || (vatAmount && invoiceTotal ? (Number(invoiceTotal.replace(/[^0-9.-]/g, '')) - Number(vatAmount.replace(/[^0-9.-]/g, ''))).toFixed(2) : null) || (exclusive ? invoiceTotal : null)
  return {
    uuid: attachment.uuid,
    supplier: supplier || null,
    amountDue: invoiceTotal || null,
    netAmount: effectiveNet,
    vatAmount: vatAmount || null,
    invoiceTotal: invoiceTotal || null,
    vatStatus,
    invoiceNumber: invoiceNumber || null,
    timestamp: attachment.timestamp || attachment.edit_date || null,
    name: attachment.attachment_name || 'Supplier invoice'
  }
}

const imageExtensions = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tif', '.tiff', '.avif'])

function attachmentFileType(item) {
  const mimeTypes = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif', 'image/bmp': '.bmp', 'image/tiff': '.tiff', 'image/avif': '.avif' }
  for (const value of [item.file_type, item.attachment_name]) {
    const text = String(value || '').toLowerCase().trim()
    if (mimeTypes[text]) return mimeTypes[text]
    const match = text.match(/\.([a-z0-9]+)(?:$|[?#])/)
    const extension = match ? `.${match[1]}` : /^[a-z0-9]+$/.test(text) ? `.${text}` : ''
    if (imageExtensions.has(extension)) return extension
  }
  return ''
}

function isImageAttachment(item) {
  if (imageExtensions.has(attachmentFileType(item))) return true
  return /photo|image/i.test(`${item.attachment_source || ''} ${item.class_name || ''}`)
}


function safeAttachmentMime(fileType, fallback) {
  const value = String(fileType || '').toLowerCase()
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(value) && !value.includes('svg')) return value
  const extensions = { pdf: 'application/pdf', '.pdf': 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain', csv: 'text/csv' }
  return extensions[value] || extensions[value.replace(/^\./, '')] || (fallback && !fallback.includes('svg') ? fallback : 'application/octet-stream')
}

function imageContentType(fileType) {
  const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.avif': 'image/avif' }
  return types[String(fileType || '').toLowerCase()] || 'application/octet-stream'
}

async function mapLimit(items, limit, fn) {
  const output = []
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      output[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return output
}
