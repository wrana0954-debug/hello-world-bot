import { App } from '@slack/bolt';
import 'dotenv/config';

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
});

// 1. Respond to @mentions in #bot-test
app.event('app_mention', async ({ event, say }) => {
  await say(`Hello, <@${event.user}>!`);
});

// 2. Respond to /hello slash command
app.command('/hello', async ({ ack, respond }) => {
  await ack();
  await respond('Hello from the bot!');
});

(async () => {
  await app.start();
  console.log('⚡️ Bolt app is running!');
})();
