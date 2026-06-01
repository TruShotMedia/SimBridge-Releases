import "jsr:@supabase/functions-js/edge-runtime.d.ts"

const NOTION_TOKEN = Deno.env.get('NOTION_TOKEN')!
const NOTION_DATABASE_ID = Deno.env.get('NOTION_DATABASE_ID') ?? '36ff2ec220f280da9c3ac1072b0ef022'
const GOOGLE_CLIENT_ID = Deno.env.get('GOOGLE_CLIENT_ID')!
const GOOGLE_CLIENT_SECRET = Deno.env.get('GOOGLE_CLIENT_SECRET')!
const GOOGLE_REFRESH_TOKEN = Deno.env.get('GOOGLE_REFRESH_TOKEN')!
const GOOGLE_CALENDAR_ID = Deno.env.get('GOOGLE_CALENDAR_ID') ?? 'primary'

async function getGoogleAccessToken(): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  })
  const data = await res.json()
  if (!data.access_token) throw new Error(`Google token error: ${JSON.stringify(data)}`)
  return data.access_token
}

async function getNotionJobs() {
  const today = new Date().toISOString().split('T')[0]
  const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DATABASE_ID}/query`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      filter: {
        property: 'Job Date',
        date: { on_or_after: today },
      },
      sorts: [{ property: 'Job Date', direction: 'ascending' }],
    }),
  })
  const data = await res.json()
  if (!data.results) throw new Error(`Notion error: ${JSON.stringify(data)}`)
  return data.results
}

async function getExistingCalendarEvents(accessToken: string): Promise<Map<string, string>> {
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR_ID)}/events` +
    `?privateExtendedProperty=notionSync%3Dtrue&maxResults=250&showDeleted=false`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  )
  const data = await res.json()
  const map = new Map<string, string>()
  for (const event of data.items ?? []) {
    const notionId = event.extendedProperties?.private?.notionPageId
    if (notionId) map.set(notionId, event.id)
  }
  return map
}

function buildCalendarEvent(job: any) {
  const title = job.properties['Task name']?.title?.[0]?.plain_text ?? 'Untitled Job'
  const client = job.properties['CLIENT']?.status?.name ?? ''
  const location = job.properties['Location']?.rich_text?.[0]?.plain_text ?? ''
  const types = (job.properties['Deliverable Type']?.multi_select ?? []).map((s: any) => s.name).join(', ')
  const priority = job.properties['Priority']?.select?.name ?? ''
  const effort = job.properties['Effort level']?.select?.name ?? ''
  const dateStart = job.properties['Job Date']?.date?.start
  const dateEnd = job.properties['Job Date']?.date?.end

  if (!dateStart) return null

  const isDatetime = dateStart.includes('T')
  const endValue = dateEnd ?? (() => {
    if (isDatetime) return dateStart
    const d = new Date(dateStart)
    d.setDate(d.getDate() + 1)
    return d.toISOString().split('T')[0]
  })()

  const descLines = [
    client && `Client: ${client}`,
    types && `Deliverable: ${types}`,
    priority && `Priority: ${priority}`,
    effort && `Effort: ${effort}`,
    '',
    `Notion: ${job.url}`,
    '— Synced from UPCOMING JOBS (RM Client Portal)',
  ].filter((l): l is string => l !== false)

  return {
    summary: client ? `${title} - ${client}` : title,
    description: descLines.join('\n'),
    location,
    ...(isDatetime
      ? {
          start: { dateTime: dateStart, timeZone: 'Australia/Brisbane' },
          end: { dateTime: endValue, timeZone: 'Australia/Brisbane' },
        }
      : {
          start: { date: dateStart },
          end: { date: endValue },
        }),
    extendedProperties: {
      private: { notionSync: 'true', notionPageId: job.id },
    },
  }
}

async function upsertCalendarEvent(accessToken: string, eventData: any, existingId?: string) {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(GOOGLE_CALENDAR_ID)}/events`
  const url = existingId ? `${base}/${existingId}` : base
  const res = await fetch(url, {
    method: existingId ? 'PUT' : 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(eventData),
  })
  return await res.json()
}

Deno.serve(async (_req) => {
  try {
    const [accessToken, jobs] = await Promise.all([
      getGoogleAccessToken(),
      getNotionJobs(),
    ])
    const existingEvents = await getExistingCalendarEvents(accessToken)

    const counts = { created: 0, updated: 0, skipped: 0 }

    for (const job of jobs) {
      const eventData = buildCalendarEvent(job)
      if (!eventData) { counts.skipped++; continue }
      const existingId = existingEvents.get(job.id)
      await upsertCalendarEvent(accessToken, eventData, existingId)
      existingId ? counts.updated++ : counts.created++
    }

    const now = new Date().toISOString()
    console.log(`[${now}] Sync complete:`, counts)
    return new Response(JSON.stringify({ success: true, ...counts, syncedAt: now }), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('Sync failed:', err)
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
})
