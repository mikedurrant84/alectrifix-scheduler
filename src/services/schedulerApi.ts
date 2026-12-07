/** Data boundary for the UI. Replace the demo implementation with calls to a separately hosted, authenticated backend when integration is approved. */
export type JobStatus = 'Confirmed' | 'In progress' | 'Needs parts' | 'Unallocated' | 'Quote' | 'Completed' | 'Work Order' | 'Unsuccessful'
export type Job = {
  id: string; jobNumber?: string; title: string; customer: string; address: string; postcode: string
  serviceM8JobUuid?: string; companyUuid?: string
  activityIds?: { uuid: string; staffUuid: string }[]; isUnscheduled?: boolean
  staffId?: string; staffIds?: string[]; date: string; start: string; duration: number; status: JobStatus
  notes: string; phone: string; color: string
}
export type Staff = { id: string; name: string; role: string; initials: string; color: string }
export type SchedulerData = { staff: Staff[]; jobs: Job[] }
export interface SchedulerApi { getSchedule(): Promise<SchedulerData> }

const demoData: SchedulerData = {
  staff: [
    { id: 'james', name: 'James Carter', role: 'Senior electrician', initials: 'JC', color: '#dcebe2' },
    { id: 'amelia', name: 'Amelia Reed', role: 'Electrician', initials: 'AR', color: '#f3e2d6' },
    { id: 'noah', name: 'Noah Williams', role: 'Apprentice', initials: 'NW', color: '#e5e0f3' },
  ],
  jobs: [
    { id: 'SM-10482', jobNumber: 'SM-10482', title: 'Consumer unit upgrade', customer: 'Sarah Mitchell', address: '18 Cedar Avenue', postcode: 'SW12 8QR', staffId: 'james', date: '2026-12-06', start: '08:30', duration: 150, status: 'In progress', notes: 'Replace existing board and test all circuits. Customer has a nervous dog; please call on arrival.', phone: '07700 900 214', color: '#dcebe2' },
    { id: 'SM-10491', jobNumber: 'SM-10491', title: 'Downlight installation', customer: 'Oliver Grant', address: '42 Park Road', postcode: 'SW11 3BB', staffId: 'amelia', date: '2026-12-06', start: '09:00', duration: 120, status: 'Confirmed', notes: 'Install six warm white LED downlights in the kitchen. Fittings supplied by customer.', phone: '07700 900 328', color: '#f4e7d4' },
    { id: 'SM-10503', jobNumber: 'SM-10503', title: 'EICR inspection', customer: 'Priya Shah', address: '7 Kingsley Court', postcode: 'SW4 7LT', staffId: 'noah', date: '2026-12-06', start: '10:00', duration: 180, status: 'Confirmed', notes: 'Landlord inspection. Tenant will provide access; allow time for full report.', phone: '07700 900 611', color: '#e6e2f2' },
    { id: 'SM-10514', jobNumber: 'SM-10514', title: 'Fault finding · kitchen ring', customer: 'Daniel Foster', address: '95 Balham High Road', postcode: 'SW17 7TB', staffId: 'james', date: '2026-12-06', start: '12:00', duration: 90, status: 'Needs parts', notes: 'Intermittent trip when kettle is used. Bring spare RCBOs and insulation tester.', phone: '07700 900 842', color: '#f3dddd' },
    { id: 'SM-10522', jobNumber: 'SM-10522', title: 'Outdoor socket & lighting', customer: 'Emma Collins', address: '3 Alder Close', postcode: 'SW18 2PN', staffId: 'amelia', date: '2026-12-07', start: '09:30', duration: 150, status: 'Confirmed', notes: 'Weatherproof socket and two garden wall lights. Check cable route with customer.', phone: '07700 900 157', color: '#dcebe2' },
    { id: 'SM-10529', jobNumber: 'SM-10529', title: 'Smoke alarm replacement', customer: 'George Bennett', address: '11 Hitherfield Road', postcode: 'SW16 2LN', staffId: 'noah', date: '2026-12-07', start: '13:00', duration: 90, status: 'Confirmed', notes: 'Replace three interlinked alarms and verify operation.', phone: '07700 900 436', color: '#e6e2f2' },
    { id: 'SM-10536', jobNumber: 'SM-10536', title: 'EV charger survey', customer: 'Chloe Martin', address: '26 Nightingale Lane', postcode: 'SW12 8NX', staffId: 'james', date: '2026-12-08', start: '10:00', duration: 60, status: 'Confirmed', notes: 'Survey only. Photograph consumer unit and proposed charger position.', phone: '07700 900 503', color: '#dcebe2' },
    { id: 'SM-10543', jobNumber: 'SM-10543', title: 'Bathroom extractor fan', customer: 'Michael Turner', address: '54 Elmfield Road', postcode: 'SW17 8AD', staffId: 'amelia', date: '2026-12-08', start: '14:00', duration: 90, status: 'Confirmed', notes: 'Replace noisy fan and check timer overrun.', phone: '07700 900 774', color: '#f4e7d4' },
    { id: 'SM-10548', jobNumber: 'SM-10548', title: 'Consumer unit inspection', customer: 'Aisha Khan', address: '2 Fernbank Mews', postcode: 'SW2 3QS', date: '2026-12-06', start: '11:00', duration: 120, status: 'Unallocated', notes: 'New request. Needs an electrician assigned.', phone: '07700 900 912', color: '#f4e7d4' },
    { id: 'SM-10551', jobNumber: 'SM-10551', title: 'Socket replacement', customer: 'Tom Ellis', address: '31 Cavendish Road', postcode: 'SW12 0BL', date: '2026-12-06', start: '14:30', duration: 60, status: 'Unallocated', notes: 'Two cracked double sockets in living room.', phone: '07700 900 685', color: '#f4e7d4' },
  ]
}
export const demoSchedulerApi: SchedulerApi = { async getSchedule() { return structuredClone(demoData) } }
