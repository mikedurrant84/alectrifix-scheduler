export type JobStatus = 'Confirmed' | 'In progress' | 'Needs parts' | 'Unallocated' | 'Quote' | 'Completed' | 'Work Order' | 'Unsuccessful'
export type Job = {
  id: string; jobNumber?: string; title: string; customer: string; address: string; postcode: string
  serviceM8JobUuid?: string; companyUuid?: string
  activityIds?: { uuid: string; staffUuid: string }[]; isUnscheduled?: boolean
  staffId?: string; staffIds?: string[]; date: string; start: string; duration: number; status: JobStatus
  notes: string; phone: string; color: string
}
export type Staff = { id: string; name: string; role: string; initials: string; color: string }
