import { App } from '@slack/bolt';
import 'dotenv/config';
import axios from 'axios';

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
});

interface Session {
  userId: string;
}
const sessions = new Map<string, Session>();

// Axios instance for ERPNext
const erp = axios.create({
  baseURL: process.env.ERPNEXT_URL,
  timeout: 10000,
  headers: {
    Authorization: `token ${process.env.ERPNEXT_API_KEY}:${process.env.ERPNEXT_API_SECRET}`,
  },
});

// Generic ERPNext fetch
async function fetchFromERPNext(
  doctype: string,
  fields: string[],
  filters: any[] = [],
  limit = 50
): Promise<any[]> {
  const res = await erp.get(`/api/resource/${encodeURIComponent(doctype)}`, {
    params: {
      fields: JSON.stringify(fields),
      filters: JSON.stringify(filters),
      limit_page_length: limit,
    },
  });
  return res.data.data || [];
}

// Employee list
async function getEmployeeList(): Promise<string> {
  const employees = await fetchFromERPNext(
    'Employee',
    ['name', 'employee_name', 'status'],
    [['status', '=', 'Active']]
  );

  if (employees.length === 0) return 'No active employees found in ERPNext.';

  const list = employees.map((e: any) => `• ${e.employee_name} (${e.name})`).join('\n');
  return `*Employee List from ERPNext:*\n${list}`;
}

// Attendance list with optional status filter
async function getAttendanceList(statusFilter?: 'Present' | 'Absent' | 'On Leave'): Promise<string> {
  const filters: any[] = [];
  if (statusFilter) filters.push(['status', '=', statusFilter]);

  const records = await fetchFromERPNext(
    'Attendance',
    ['employee', 'employee_name', 'attendance_date', 'status'],
    filters
  );

  if (records.length === 0) {
    return statusFilter
      ? `No attendance records found with status: ${statusFilter}.`
      : 'No attendance records found in ERPNext.';
  }

  const list = records
    .slice(0, 10)
    .map((r: any) => `• ${r.employee_name || r.employee} — ${r.attendance_date} — ${r.status}`)
    .join('\n');

  const title = statusFilter
    ? `*Attendance (${statusFilter}) from ERPNext:*`
    : '*Recent Attendance from ERPNext:*';

  return `${title}\n${list}`;
}

// Count attendance by status
async function countAttendance(status: 'Present' | 'Absent' | 'On Leave'): Promise<string> {
  const records = await fetchFromERPNext(
    'Attendance',
    ['employee', 'status'],
    [['status', '=', status]]
  );
  return `There are *${records.length}* employee(s) with status *${status}*.`;
}

// Leave applications list
async function getLeaveList(): Promise<string> {
  const records = await fetchFromERPNext(
    'Leave Application',
    ['name', 'employee', 'leave_type', 'from_date', 'to_date', 'status']
  );

  if (records.length === 0) return 'No leave applications found in ERPNext.';

  const list = records
    .slice(0, 10)
    .map((r: any) => `• ${r.employee} — ${r.leave_type} — ${r.from_date} to ${r.to_date} — ${r.status}`)
    .join('\n');

  return `*Leave Applications from ERPNext:*\n${list}`;
}

// Answer HR questions
async function answerHRQuestion(text: string): Promise<string> {
  if (text.includes('employee') || text.includes('list') || text.includes('staff')) {
    return getEmployeeList();
  }

  if (text.includes('how many') || text.includes('count') || text.includes('number of')) {
    if (text.includes('present')) return countAttendance('Present');
    if (text.includes('absent')) return countAttendance('Absent');
    if (text.includes('leave')) return countAttendance('On Leave');
  }

  if (text.includes('present')) return getAttendanceList('Present');
  if (text.includes('absent')) return getAttendanceList('Absent');
  if (text.includes('on leave')) return getAttendanceList('On Leave');
  if (text.includes('leave') && (text.includes('application') || text.includes('applied'))) {
    return getLeaveList();
  }
  if (text.includes('attendance')) return getAttendanceList();

  if (text.includes('salary') || text.includes('pay')) {
    return 'For salary questions, please contact HR at hr@company.com.';
  }
  if (text.includes('policy') || text.includes('rules')) {
    return 'You can find company policies in the #all-waleed channel.';
  }

  return `Thanks for your question! I'm still learning. Try asking about "employees", "attendance", "present", "absent", "on leave", "leave application", "salary", or "policy".`;
}

// Leave modal view (only Leave Without Pay, all active employees)
async function getLeaveModalView() {
  const employees = await fetchFromERPNext(
    'Employee',
    ['name', 'employee_name'],
    [['status', '=', 'Active']]
  );

  const employeeOptions =
    employees.length > 0
      ? employees.map((e: any) => ({
          text: { type: 'plain_text' as const, text: e.employee_name || e.name },
          value: e.name,
        }))
      : [
          {
            text: { type: 'plain_text' as const, text: 'No active employees found' },
            value: 'NONE',
          },
        ];

  return {
    type: 'modal' as const,
    callback_id: 'leave_application_modal',
    title: { type: 'plain_text' as const, text: 'Apply for Leave' },
    submit: { type: 'plain_text' as const, text: 'Submit' },
    close: { type: 'plain_text' as const, text: 'Cancel' },
    blocks: [
      {
        type: 'input' as const,
        block_id: 'employee_block',
        label: { type: 'plain_text' as const, text: 'Employee' },
        element: {
          type: 'static_select' as const,
          action_id: 'employee_select',
          placeholder: { type: 'plain_text' as const, text: 'Select employee' },
          options: employeeOptions,
        },
      },
      {
        type: 'input' as const,
        block_id: 'leave_type_block',
        label: { type: 'plain_text' as const, text: 'Leave Type' },
        element: {
          type: 'static_select' as const,
          action_id: 'leave_type_select',
          placeholder: { type: 'plain_text' as const, text: 'Leave Without Pay' },
          options: [
            {
              text: { type: 'plain_text' as const, text: 'Leave Without Pay' },
              value: 'Leave Without Pay',
            },
          ],
          initial_option: {
            text: { type: 'plain_text' as const, text: 'Leave Without Pay' },
            value: 'Leave Without Pay',
          },
        },
      },
      {
        type: 'input' as const,
        block_id: 'from_date_block',
        label: { type: 'plain_text' as const, text: 'From Date' },
        element: { type: 'datepicker' as const, action_id: 'from_date' },
      },
      {
        type: 'input' as const,
        block_id: 'to_date_block',
        label: { type: 'plain_text' as const, text: 'To Date' },
        element: { type: 'datepicker' as const, action_id: 'to_date' },
      },
      {
        type: 'input' as const,
        block_id: 'reason_block',
        label: { type: 'plain_text' as const, text: 'Reason' },
        element: {
          type: 'plain_text_input' as const,
          action_id: 'reason',
          multiline: true,
          placeholder: { type: 'plain_text' as const, text: 'Optional reason' },
        },
        optional: true,
      },
    ],
  };
}

// Message with "Apply for Leave" button
function getApplyLeaveMessage() {
  return {
    text: 'Click the button below to apply for leave.',
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: '📝 Click the button below to open the leave application form.',
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'Apply for Leave' },
            style: 'primary',
            action_id: 'apply_leave_button',
          },
        ],
      },
    ],
  };
}

// 1. @mention handler
app.event('app_mention', async ({ event, say }) => {
  if (!event.user) return;

  const text = event.text.toLowerCase();

  if (
    text.includes('apply leave') ||
    text.includes('apply for leave') ||
    text.includes('want to apply leave')
  ) {
    await say({
      ...getApplyLeaveMessage(),
      thread_ts: event.ts,
    });
    return;
  }

  if (text.includes('hi') || text.includes('hello') || text.includes('hey')) {
    sessions.set(event.ts, { userId: event.user });
    await say({
      text: `Hello, <@${event.user}>! How may I help you?`,
      thread_ts: event.ts,
    });
    return;
  }

  try {
    const reply = await answerHRQuestion(text);
    await say({ text: reply, thread_ts: event.ts });
  } catch (error) {
    console.error('ERPNext error:', error);
    await say({
      text: 'Sorry, I could not reach ERPNext right now.',
      thread_ts: event.ts,
    });
  }
});

// 2. Thread follow-up handler
app.message(async ({ message, say }) => {
  if (
    message.subtype ||
    !('user' in message) ||
    !message.user ||
    !('text' in message) ||
    !message.text
  ) {
    return;
  }

  if (message.text.includes('<@')) return;
  if (!message.thread_ts) return;

  let session = sessions.get(message.thread_ts);
  if (!session) {
    session = { userId: message.user };
    sessions.set(message.thread_ts, session);
  }

  const text = message.text.toLowerCase();

  if (text.includes('hi') || text.includes('hello') || text.includes('hey')) {
    await say({
      text: `Hello, <@${session.userId}>! How may I help you?`,
      thread_ts: message.thread_ts,
    });
    return;
  }

  if (text.includes('bye') || text.includes('thanks') || text.includes('thank you')) {
    sessions.delete(message.thread_ts);
    await say({
      text: `You're welcome, <@${session.userId}>! 👋`,
      thread_ts: message.thread_ts,
    });
    return;
  }

  try {
    if (
      text.includes('apply leave') ||
      text.includes('apply for leave') ||
      text.includes('want to apply leave')
    ) {
      await say({
        ...getApplyLeaveMessage(),
        thread_ts: message.thread_ts,
      });
    } else {
      const reply = await answerHRQuestion(text);
      await say({ text: reply, thread_ts: message.thread_ts });
    }
  } catch (error) {
    console.error('ERPNext error:', error);
    await say({
      text: 'Sorry, I could not reach ERPNext right now.',
      thread_ts: message.thread_ts,
    });
  }
});

// 3. Slash commands
app.command('/hello', async ({ ack, respond }) => {
  await ack();
  await respond('Hello from the bot! How may I help you?');
});

app.command('/status', async ({ ack, respond }) => {
  await ack();
  try {
    await fetchFromERPNext('Employee', ['name'], [['status', '=', 'Active']], 1);
    await respond('✅ Bot is running and ERPNext is reachable.');
  } catch {
    await respond('❌ Bot is running but ERPNext is not reachable.');
  }
});

app.command('/apply-leave', async ({ ack, body, client }) => {
  await ack();
  const view = await getLeaveModalView();
  await client.views.open({
    trigger_id: body.trigger_id,
    view,
  });
});

app.command('/attendance', async ({ ack, command, respond }) => {
  await ack();
  const input = command.text.trim();
  if (!input) {
    await respond('Usage: /attendance <employee name or ID>');
    return;
  }

  try {
    const employees = await fetchFromERPNext(
      'Employee',
      ['name', 'employee_name'],
      [['status', '=', 'Active']]
    );

    const normalizedInput = input.toLowerCase().replace(/\s+/g, '');
    const inputLower = input.toLowerCase();

    const match = employees.find((e: any) => {
      const id = (e.name || '').toLowerCase();
      const name = (e.employee_name || '').toLowerCase().replace(/\s+/g, '');
      return id === inputLower || name.includes(normalizedInput) || id.includes(inputLower);
    });

    if (!match) {
      await respond(`Employee "${input}" not found.`);
      return;
    }

    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const firstDay = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDayDate = new Date(year, month, 0);
    const lastDay = `${year}-${String(month).padStart(2, '0')}-${String(lastDayDate.getDate()).padStart(2, '0')}`;

    const records = await fetchFromERPNext(
      'Attendance',
      ['employee', 'employee_name', 'attendance_date', 'status', 'late_entry'],
      [
        ['employee', '=', match.name],
        ['attendance_date', '>=', firstDay],
        ['attendance_date', '<=', lastDay],
      ]
    );

    let present = 0;
    let absent = 0;
    let onLeave = 0;
    let late = 0;

    for (const r of records) {
      if (r.status === 'Present') present++;
      else if (r.status === 'Absent') absent++;
      else if (r.status === 'On Leave') onLeave++;
      if (r.late_entry === 1) late++;
    }

    const summary =
      `*Attendance for ${match.employee_name} (${match.name}) — ${String(month).padStart(2, '0')}/${year}*\n` +
      `• Present: ${present}\n` +
      `• Absent: ${absent}\n` +
      `• On Leave: ${onLeave}\n` +
      `• Late: ${late}`;

    await respond(summary);
  } catch (error) {
    console.error('Attendance command error:', error);
    await respond('Could not fetch attendance from ERPNext.');
  }
});

app.command('/missing-checkins', async ({ ack, command, client, respond }) => {
  await ack();

  try {
    const input = command.text.trim().toLowerCase();

    let employees = await fetchFromERPNext(
      'Employee',
      ['name', 'employee_name'],
      [['status', '=', 'Active']]
    );

    // Filter by employee if a name/ID was provided (loose match, ignores spaces)
    if (input) {
      const normalizedInput = input.replace(/\s+/g, '');

      employees = employees.filter((e: any) => {
        const id = (e.name || '').toLowerCase();
        const name = (e.employee_name || '').toLowerCase().replace(/\s+/g, '');
        return id === input || name.includes(normalizedInput) || id.includes(input);
      });

      if (employees.length === 0) {
        await respond(`Employee "${command.text.trim()}" not found.`);
        return;
      }
    }

    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const firstDay = `${year}-${String(month).padStart(2, '0')}-01`;
    const todayStr = `${year}-${String(month).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const holidays = await fetchFromERPNext(
      'Holiday',
      ['holiday_date', 'description', 'weekly_off'],
      [
        ['holiday_date', '>=', firstDay],
        ['holiday_date', '<=', todayStr],
      ]
    );
    const holidayDates = new Set(holidays.map((h: any) => h.holiday_date));

    const attendance = await fetchFromERPNext(
      'Attendance',
      ['employee', 'attendance_date'],
      [
        ['attendance_date', '>=', firstDay],
        ['attendance_date', '<=', todayStr],
      ]
    );
    const attendanceSet = new Set(
      attendance.map((a: any) => `${a.employee}|${a.attendance_date}`)
    );

    const leaves = await fetchFromERPNext(
      'Leave Application',
      ['employee', 'from_date', 'to_date'],
      [
        ['status', '=', 'Approved'],
        ['docstatus', '=', 1],
        ['from_date', '<=', todayStr],
        ['to_date', '>=', firstDay],
      ]
    );

    const workingDays: string[] = [];
    for (let d = 1; d <= now.getDate(); d++) {
      const date = new Date(year, month - 1, d);
      const dayOfWeek = date.getDay();
      if (dayOfWeek === 0 || dayOfWeek === 6) continue;
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (holidayDates.has(dateStr)) continue;
      workingDays.push(dateStr);
    }

    const missing: string[] = [];
    for (const emp of employees) {
      const missingDays: string[] = [];
      for (const day of workingDays) {
        const hasAtt = attendanceSet.has(`${emp.name}|${day}`);
        const onLeave = leaves.some(
          (l: any) =>
            l.employee === emp.name && l.from_date <= day && l.to_date >= day
        );
        if (!hasAtt && !onLeave) {
          missingDays.push(day);
        }
      }
      if (missingDays.length > 0) {
        const preview = missingDays.slice(0, 3).join(', ');
        const extra = missingDays.length > 3 ? ` (+${missingDays.length - 3} more)` : '';
        missing.push(
          `• ${emp.employee_name} (${emp.name}): ${missingDays.length} missing — ${preview}${extra}`
        );
      }
    }

    const message =
      missing.length > 0
        ? `*Missing check-ins this month:*\n${missing.join('\n')}`
        : '✅ All selected employees have check-ins or approved leave for working days.';

    const channel = process.env.SLACK_NOTIFY_CHANNEL || '#bot-test';
    await client.chat.postMessage({ channel, text: message });
    await respond('✅ Missing check-ins report posted to #bot-test.');
  } catch (error) {
    console.error('Missing check-ins error:', error);
    await respond('Could not fetch missing check-ins from ERPNext.');
  }
});

// 4. Button action → open modal
app.action('apply_leave_button', async ({ ack, body, client }) => {
  await ack();

  if ('trigger_id' in body) {
    const view = await getLeaveModalView();
    await client.views.open({
      trigger_id: body.trigger_id,
      view,
    });
  }
});

// 5. Modal submission → create Leave Application in ERPNext
app.view('leave_application_modal', async ({ ack, body, view, client }) => {
  const values = view.state.values;

  const employee = values.employee_block.employee_select.selected_option?.value;
  const fromDate = values.from_date_block.from_date.selected_date;
  const toDate = values.to_date_block.to_date.selected_date;
  const reason = values.reason_block.reason.value || '';

  if (!fromDate || !toDate) {
    await ack({
      response_action: 'errors',
      errors: { from_date_block: 'Please select both dates.' },
    });
    return;
  }

  if (fromDate > toDate) {
    await ack({
      response_action: 'errors',
      errors: { to_date_block: 'To date must be after From date.' },
    });
    return;
  }

  if (!employee || employee === 'NONE') {
    await ack({
      response_action: 'errors',
      errors: { employee_block: 'Please select a valid employee.' },
    });
    return;
  }

  await ack();

  try {
    const empRes = await erp.get(`/api/resource/Employee/${encodeURIComponent(employee)}`);
    const company = empRes.data.data.company;

    const res = await erp.post('/api/resource/Leave Application', {
      employee: employee,
      leave_type: 'Leave Without Pay',
      from_date: fromDate,
      to_date: toDate,
      description: reason,
      company: company,
      status: 'Open',
    });

    const leaveId = res.data.data.name;

    const channelToNotify =
      (body as any).channel?.id || process.env.SLACK_NOTIFY_CHANNEL || '#bot-test';

    await client.chat.postMessage({
      channel: channelToNotify,
      text: `✅ Leave Application created: *${leaveId}* for ${employee} (${fromDate} to ${toDate}).`,
    });
  } catch (error: any) {
    console.error('Leave creation error:', error.response?.data || error.message);

    let errorMsg = error.message;
    if (error.response?.data) {
      const data = error.response.data;
      if (data._server_messages) {
        try {
          const msgs = JSON.parse(data._server_messages);
          errorMsg = msgs.map((m: string) => JSON.parse(m).message).join('\n');
        } catch {
          errorMsg = JSON.stringify(data);
        }
      } else if (data.exception) {
        errorMsg = data.exception;
      } else {
        errorMsg = JSON.stringify(data);
      }
    }

    const channelToNotify =
      (body as any).channel?.id || process.env.SLACK_NOTIFY_CHANNEL || '#bot-test';

    await client.chat.postMessage({
      channel: channelToNotify,
      text: `❌ Could not create Leave Application:\n${errorMsg}`,
    });
  }
});

app.error(async (error) => {
  console.error('Unhandled Bolt error:', error);
});

(async () => {
  await app.start();
  console.log('⚡️ Bolt app is running!');
})();
