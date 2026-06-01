// ============================================================
// Notion → Google Calendar Daily Sync
// RM Client Portal — UPCOMING JOBS
//
// Setup:
//   1. Go to script.google.com → New project
//   2. Paste this entire file
//   3. Replace YOUR_NOTION_TOKEN_HERE with your Notion token
//   4. Click Run → syncNotionJobsToCalendar (approve permissions)
//   5. Set a daily trigger: Triggers → Add Trigger →
//        Function: syncNotionJobsToCalendar
//        Event: Time-driven → Day timer → 6am–7am
// ============================================================

var NOTION_TOKEN = 'YOUR_NOTION_TOKEN_HERE';
var NOTION_DATABASE_ID = '36ff2ec220f280da9c3ac1072b0ef022';
var CALENDAR_ID = 'primary'; // syncs to info@fearlessau.com

function syncNotionJobsToCalendar() {
  var calendar = CalendarApp.getCalendarById(CALENDAR_ID) || CalendarApp.getDefaultCalendar();
  var jobs = getUpcomingNotionJobs();

  Logger.log('Found ' + jobs.length + ' upcoming job(s) in Notion.');

  for (var i = 0; i < jobs.length; i++) {
    var job = jobs[i];
    try {
      syncJob(calendar, job);
    } catch (e) {
      Logger.log('Error syncing job ' + job.id + ': ' + e.message);
    }
  }

  Logger.log('Sync complete.');
}

function syncJob(calendar, job) {
  var title     = getTitle(job);
  var client    = getStatus(job, 'CLIENT');
  var location  = getText(job, 'Location');
  var types     = getMultiSelect(job, 'Deliverable Type');
  var priority  = getSelect(job, 'Priority');
  var effort    = getSelect(job, 'Effort level');
  var dateStart = getDateStart(job, 'Job Date');
  var calEventId = getText(job, 'Calendar Event ID');

  if (!dateStart) {
    Logger.log('Skipping "' + title + '" — no Job Date set.');
    return;
  }

  var eventTitle = client ? title + ' - ' + client : title;
  var description = [
    client    ? 'Client: ' + client       : '',
    types     ? 'Deliverable: ' + types   : '',
    priority  ? 'Priority: ' + priority   : '',
    effort    ? 'Effort: ' + effort       : '',
    '',
    'Notion: https://www.notion.so/' + job.id.replace(/-/g, ''),
    '— Synced from UPCOMING JOBS (RM Client Portal)',
  ].filter(Boolean).join('\n');

  // Parse date — dateStart is YYYY-MM-DD
  var parts = dateStart.split('-');
  var start = new Date(parts[0], parts[1] - 1, parts[2]);
  var end   = new Date(parts[0], parts[1] - 1, parseInt(parts[2]) + 1);

  if (calEventId) {
    // Update existing calendar event
    try {
      var existing = calendar.getEventById(calEventId);
      if (existing) {
        existing.setTitle(eventTitle);
        existing.setDescription(description);
        if (location) existing.setLocation(location);
        Logger.log('Updated: ' + eventTitle);
        return;
      }
    } catch (e) {
      // Event no longer exists in Calendar — fall through to create
    }
  }

  // Create new event
  var options = { description: description };
  if (location) options.location = location;
  var newEvent = calendar.createAllDayEvent(eventTitle, start, end, options);

  // Save the new event ID back to Notion
  saveCalendarEventId(job.id, newEvent.getId());
  Logger.log('Created: ' + eventTitle + ' (ID saved to Notion)');
}

// ── Notion API helpers ──────────────────────────────────────

function getUpcomingNotionJobs() {
  var today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');

  var response = UrlFetchApp.fetch(
    'https://api.notion.com/v1/databases/' + NOTION_DATABASE_ID + '/query',
    {
      method: 'post',
      headers: {
        'Authorization': 'Bearer ' + NOTION_TOKEN,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
      },
      payload: JSON.stringify({
        filter: {
          property: 'Job Date',
          date: { on_or_after: today },
        },
        sorts: [{ property: 'Job Date', direction: 'ascending' }],
      }),
      muteHttpExceptions: true,
    }
  );

  var data = JSON.parse(response.getContentText());
  if (!data.results) {
    Logger.log('Notion API error: ' + response.getContentText());
    return [];
  }
  return data.results;
}

function saveCalendarEventId(pageId, eventId) {
  UrlFetchApp.fetch(
    'https://api.notion.com/v1/pages/' + pageId,
    {
      method: 'patch',
      headers: {
        'Authorization': 'Bearer ' + NOTION_TOKEN,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
      },
      payload: JSON.stringify({
        properties: {
          'Calendar Event ID': {
            rich_text: [{ type: 'text', text: { content: eventId } }],
          },
        },
      }),
      muteHttpExceptions: true,
    }
  );
}

// ── Property extractors ─────────────────────────────────────

function getTitle(job) {
  try { return job.properties['Task name'].title[0].plain_text; } catch(e) { return 'Untitled Job'; }
}
function getText(job, prop) {
  try { return job.properties[prop].rich_text[0].plain_text; } catch(e) { return ''; }
}
function getSelect(job, prop) {
  try { return job.properties[prop].select.name; } catch(e) { return ''; }
}
function getStatus(job, prop) {
  try { return job.properties[prop].status.name; } catch(e) { return ''; }
}
function getMultiSelect(job, prop) {
  try { return job.properties[prop].multi_select.map(function(s){ return s.name; }).join(', '); } catch(e) { return ''; }
}
function getDateStart(job, prop) {
  try { return job.properties[prop].date.start; } catch(e) { return null; }
}
