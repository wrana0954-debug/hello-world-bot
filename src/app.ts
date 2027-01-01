import 'dotenv/config';
import { App } from '@slack/bolt';
import axios from 'axios';
import { formatDate, formatTime, getMonthRange } from './dateUtils';

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
});

const erp = axios.create({
  baseURL: process.env.ERPNEXT_URL,
  timeout: 10000,
  headers: {
    Authorization: `token ${process.env.ERPNEXT_API_KEY}:${process.env.ERPNEXT_API_SECRET}`,
  },
});

// ---------- Helpers ----------

// Fetches all records (limit_page_length: 0)
async function fetchFromERPNext(doctype: string, fields: string[], filters: any[] = []): Promise<any[]> {
  const res = await erp.get(`/api/resource/${encodeURIComponent(doctype)}`, {
    params: { fields: JSON.stringify(fields), filters: JSON.stringify(filters), limit_page_length: 0 },
  });
  return res.data.data || [];
}

const isHR = (slackId: string) =>
  (process.env.HR_USER_IDS || '').split(',').map((id) => id.trim()).includes(slackId);

const clean = (s: string) => (s || '').toLowerCase().replace(/\s+/g, '');

const activeEmployees = () =>
  fetchFromERPNext('Employee', ['name', 'employee_name', 'company', 'user_id'], [['status', '=', 'Active']]);

// Match the Slack user to their employee: Slack email -> Employee.user_id
async function getOwnEmployee(client: any, slackId: string) {
  const info = await client.users.info({ user: slackId });
  const email = info.user?.profile?.email?.toLowerCase();
  const found = (await activeEmployees()).filter((e) => email && e.user_id?.toLowerCase() === email);
  return found.length === 1 ? found[0] : null;
}

// HR: everyone, or the person named. Others: only themselves.
async function resolveTarget(client: any, slackId: string, typed: string) {
  const wanted = clean(typed);
  const matches = (e: any) => clean(e.name) === wanted || clean(e.employee_name) === wanted;

  if (isHR(slackId)) {
    const all = await activeEmployees();
    if (!wanted) return { emps: all, error: '' };
    const exact = all.filter(matches);
    const found = exact.length ? exact : all.filter((e) => clean(e.employee_name).includes(wanted));
    if (found.length === 1) return { emps: found, error: '' };
    const names = found.map((e) => `${e.employee_name} (${e.name})`).join(', ');
    return { emps: [], error: found.length ? `More than one match, use the ID: ${names}` : `No employee matches "${typed}".` };
  }

  const me = await getOwnEmployee(client, slackId);
  if (!me) return { emps: [], error: 'Your Slack email is not linked to an employee. Please contact HR.' };
  if (wanted && !matches(me)) return { emps: [], error: 'You can only see your own data.' };
  return { emps: [me], error: '' };
}

// Submitted attendance for the current month
function monthAttendance(employee?: string) {
  const [firstDay, lastDay] = getMonthRange();
  const filters: any[] = [
    ['docstatus', '=', 1],
    ['attendance_date', '>=', firstDay],
    ['attendance_date', '<=', lastDay],
  ];
  if (employee) filters.push(['employee', '=', employee]);
  return fetchFromERPNext(
    'Attendance',
    ['employee', 'attendance_date', 'status', 'late_entry', 'early_exit', 'in_time', 'out_time'],
    filters
  );
}

const lateShort = (records: any[]) => ({
  late: records.filter((r) => r.late_entry).length,
  short: records.filter((r) => r.early_exit).length,
});

// ---------- @mentions, DMs and threads ----------

const HELP = 'Use `/late-summary` or `/attendance` to see your own data, or `/apply-leave` to apply for leave.';

async function answer(text: string, userId: string): Promise<string> {
  if (/\b(hi|hello|hey)\b/.test(text)) return `Hello, <@${userId}>! How may I help you?`;
  if (/\b(bye|thanks|thank you)\b/.test(text)) return `You're welcome, <@${userId}>! 👋`;
  if (/\b(salary|pay)\b/.test(text)) return 'For salary questions, please contact HR at hr@company.com.';
  if (/policy|rules/.test(text)) return 'You can find company policies in the #all-waleed channel.';
  if (/apply (for )?leave/.test(text)) return 'Type `/apply-leave` to open the leave form.';

  // Other people's data is only for HR
  if (isHR(userId) && /employee|staff/.test(text)) {
    const list = (await activeEmployees()).map((e) => `• ${e.employee_name} (${e.name})`);
    return `*Employees:*\n${list.join('\n')}`;
  }
  return isHR(userId) ? `${HELP} Add a name to look up one employee.` : HELP;
}

async function reply(text: string, userId: string, say: any, thread_ts?: string) {
  try {
    await say({ text: await answer(text.toLowerCase(), userId), thread_ts });
  } catch (error) {
    console.error('ERPNext error:', error);
    await say({ text: 'Sorry, I could not reach ERPNext right now.', thread_ts });
  }
}

const threads = new Set<string>();

app.event('app_mention', async ({ event, say }) => {
  if (!event.user) return;
  const thread = event.thread_ts || event.ts;
  threads.add(thread);
  await reply(event.text, event.user, say, thread);
});

app.message(async ({ message, say }) => {
  if (message.subtype || !message.user || !message.text || message.text.includes('<@')) return;
  if (message.channel_type === 'im') {
    await reply(message.text, message.user, say, message.thread_ts);
  } else if (message.thread_ts && threads.has(message.thread_ts)) {
    await reply(message.text, message.user, say, message.thread_ts);
  }
});

// ---------- Slash commands ----------

app.command('/hello', async ({ ack, respond }) => {
  await ack();
  await respond('Hello from the bot! How may I help you?');
});

app.command('/status', async ({ ack, respond }) => {
  await ack();
  try {
    await fetchFromERPNext('Employee', ['name']);
    await respond('✅ Bot is running and ERPNext is reachable.');
  } catch {
    await respond('❌ Bot is running but ERPNext is not reachable.');
  }
});

// Own counts by DM. HR can add a name to see one person's days.
app.command('/late-summary', async ({ ack, command, client, respond }) => {
  await ack();
  try {
    const typed = command.text.trim();
    const { emps, error } = await resolveTarget(client, command.user_id, typed);
    if (error) {
      await respond(`❌ ${error}`);
      return;
    }
    const all = await monthAttendance();
    const [firstDay, lastDay] = getMonthRange();
    const lines = [`*Late & short hours, ${firstDay} to ${lastDay}*`];
    for (const emp of emps) {
      const { late, short } = lateShort(all.filter((r) => r.employee === emp.name));
      lines.push(`• ${emp.employee_name} (${emp.name}): late ${late}, short hours ${short}`);
    }
    // Day-by-day detail only for an HR lookup
    if (typed && isHR(command.user_id)) {
      const records = all.filter((r) => r.employee === emps[0].name);
      records.sort((a, b) => a.attendance_date.localeCompare(b.attendance_date));
      for (const r of records) {
        const flags = `${r.late_entry ? ' LATE' : ''}${r.early_exit ? ' SHORT' : ''}`;
        lines.push(`${r.attendance_date}: ${r.status}, in ${formatTime(r.in_time)}, out ${formatTime(r.out_time)}${flags}`);
      }
    }
    await client.chat.postMessage({ channel: command.user_id, text: lines.join('\n') });
    await respond('✅ Sent to your DM.');
  } catch (error) {
    console.error('Late summary error:', error);
    await respond('❌ Could not fetch the late summary.');
  }
});

// HR only, posted to the HR channel
app.command('/late-summary-all', async ({ ack, command, client, respond }) => {
  await ack();
  try {
    if (!isHR(command.user_id)) {
      await respond('❌ Only HR can run this command.');
      return;
    }
    const channel = process.env.SLACK_HR_CHANNEL;
    if (!channel) {
      await respond('❌ SLACK_HR_CHANNEL is not set in .env.');
      return;
    }
    const records = await monthAttendance();
    const lines = (await activeEmployees()).flatMap((e) => {
      const { late, short } = lateShort(records.filter((r) => r.employee === e.name));
      return late || short ? [`• ${e.employee_name} (${e.name}): late ${late}, short hours ${short}`] : [];
    });
    const [firstDay, lastDay] = getMonthRange();
    await client.chat.postMessage({
      channel,
      text: `*Late & short-hours summary (${firstDay} to ${lastDay})*\n${lines.join('\n') || 'Nothing this month.'}`,
    });
    await respond('✅ Summary posted to the HR channel.');
  } catch (error) {
    console.error('Late summary all error:', error);
    await respond('❌ Could not post the summary.');
  }
});

app.command('/attendance', async ({ ack, command, client, respond }) => {
  await ack();
  try {
    const { emps, error } = await resolveTarget(client, command.user_id, command.text.trim());
    if (error) {
      await respond(`❌ ${error}`);
      return;
    }
    const all = await monthAttendance();
    const lines = emps.map((emp) => {
      const records = all.filter((r) => r.employee === emp.name);
      const count = (status: string) => records.filter((r) => r.status === status).length;
      const { late, short } = lateShort(records);
      return (
        `*${emp.employee_name}* (${emp.name})\n` +
        `Present ${count('Present')} | Absent ${count('Absent')} | Leave ${count('On Leave')} | ` +
        `Half Day ${count('Half Day')} | WFH ${count('Work From Home')} | Late ${late} | Short ${short}`
      );
    });
    await respond(`*Attendance, this month*\n\n${lines.join('\n\n') || 'No employees found.'}`);
  } catch (error) {
    console.error('Attendance error:', error);
    await respond('❌ Could not fetch attendance.');
  }
});

app.command('/missing-checkins', async ({ ack, command, client, respond }) => {
  await ack();
  try {
    const { emps, error } = await resolveTarget(client, command.user_id, command.text.trim());
    if (error) {
      await respond(`❌ ${error}`);
      return;
    }
    const now = new Date();
    const [firstDay] = getMonthRange(now);
    const today = formatDate(now);
    const holidays = await fetchFromERPNext('Holiday', ['holiday_date'], [
      ['holiday_date', '>=', firstDay],
      ['holiday_date', '<=', today],
    ]);
    const leaves = await fetchFromERPNext('Leave Application', ['employee', 'from_date', 'to_date'], [
      ['status', '=', 'Approved'],
      ['docstatus', '=', 1],
    ]);
    const records = await monthAttendance();
    const off = new Set(holidays.map((h) => h.holiday_date));

    const lines = emps.map((emp) => {
      const done = new Set(records.filter((r) => r.employee === emp.name).map((r) => r.attendance_date));
      const missing: string[] = [];
      for (let d = 1; d <= now.getDate(); d++) {
        const date = new Date(now.getFullYear(), now.getMonth(), d);
        const day = formatDate(date);
        const weekend = date.getDay() === 0 || date.getDay() === 6;
        const onLeave = leaves.some((l) => l.employee === emp.name && l.from_date <= day && l.to_date >= day);
        if (!weekend && !off.has(day) && !onLeave && !done.has(day)) missing.push(day);
      }
      return `• ${emp.employee_name} (${emp.name}): ${missing.join(', ') || 'none'}`;
    });
    await respond(`*Missing check-ins, this month*\n${lines.join('\n') || 'No employees found.'}`);
  } catch (error) {
    console.error('Missing check-ins error:', error);
    await respond('❌ Could not fetch missing check-ins.');
  }
});

// ---------- Leave form: always for the person using it ----------

function leaveModal(): any {
  const input = (block_id: string, label: string, element: any, optional = false) => ({
    type: 'input',
    block_id,
    optional,
    label: { type: 'plain_text', text: label },
    element,
  });
  return {
    type: 'modal',
    callback_id: 'leave_application_modal',
    title: { type: 'plain_text', text: 'Apply for Leave' },
    submit: { type: 'plain_text', text: 'Submit' },
    blocks: [
      input('from', 'From date', { type: 'datepicker', action_id: 'value' }),
      input('to', 'To date', { type: 'datepicker', action_id: 'value' }),
      input('reason', 'Reason (Leave Without Pay)', { type: 'plain_text_input', action_id: 'value', multiline: true }, true),
    ],
  };
}

app.command('/apply-leave', async ({ ack, body, client }) => {
  await ack();
  await client.views.open({ trigger_id: body.trigger_id, view: leaveModal() });
});

app.view('leave_application_modal', async ({ ack, body, view, client }) => {
  const from = view.state.values.from.value.selected_date!;
  const to = view.state.values.to.value.selected_date!;
  if (from > to) {
    await ack({ response_action: 'errors', errors: { to: 'To date cannot be before From date.' } });
    return;
  }
  await ack();

  const dm = (text: string) => client.chat.postMessage({ channel: body.user.id, text });
  try {
    const emp = await getOwnEmployee(client, body.user.id);
    if (!emp) {
      await dm('❌ Your Slack email is not linked to an employee. Please contact HR.');
      return;
    }
    const res = await erp.post('/api/resource/Leave Application', {
      employee: emp.name,
      company: emp.company,
      leave_type: 'Leave Without Pay',
      from_date: from,
      to_date: to,
      description: view.state.values.reason.value.value || '',
      status: 'Open',
    });
    await dm(`✅ Leave Application created: ${res.data.data.name} (${from} to ${to}).`);
  } catch (error: any) {
    console.error('Leave creation error:', error.response?.data || error.message);
    await dm(`❌ Could not create the leave application: ${error.response?.data?.exception || error.message}`);
  }
});

app.error(async (error) => {
  console.error('Unhandled Bolt error:', error);
});

(async () => {
  await app.start();
  console.log('⚡️ Bolt app is running!');
})();
