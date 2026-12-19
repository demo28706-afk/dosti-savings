import readline from 'node:readline';
import { disconnectPrisma, getPrisma } from '../db/client';
import { AuthService } from '../services/auth.service';

function prompt(rl: readline.Interface, question: string): Promise<string> {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer.trim())));
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    if (!stdin.isTTY) {
      const rl = readline.createInterface({ input: stdin });
      rl.once('line', (line) => {
        rl.close();
        resolve(line.trim());
      });
      return;
    }

    let password = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const onData = (ch: string) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        stdout.write('\n');
        resolve(password);
      } else if (ch === '\u0003') {
        stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        if (password.length > 0) {
          password = password.slice(0, -1);
          stdout.write('\b \b');
        }
      } else {
        password += ch;
        stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

/**
 * Safe first-time setup command to create/configure the two authorized Dosti Savings web accounts.
 * Passwords are hashed with Argon2id immediately and never stored or printed in plaintext.
 *
 * Non-interactive CI/env mode (optional):
 *   SETUP_F1_NAME, SETUP_F1_USER, SETUP_F1_PASS, SETUP_F1_PHONE?
 *   SETUP_F2_NAME, SETUP_F2_USER, SETUP_F2_PASS, SETUP_F2_PHONE?
 *   SETUP_DAILY_TARGET_PKR?, SETUP_GOAL_PKR?, SETUP_REMINDER_TIME?
 */
async function main() {
  const prisma = getPrisma();
  const auth = new AuthService(prisma);

  const envMode =
    process.env.SETUP_F1_USER &&
    process.env.SETUP_F1_PASS &&
    process.env.SETUP_F2_USER &&
    process.env.SETUP_F2_PASS;

  let input;
  if (envMode) {
    input = {
      groupName: process.env.GROUP_NAME || 'Dosti Savings',
      dailyTargetPkr: process.env.SETUP_DAILY_TARGET_PKR
        ? Number(process.env.SETUP_DAILY_TARGET_PKR)
        : 200,
      savingsGoalPkr: process.env.SETUP_GOAL_PKR ? Number(process.env.SETUP_GOAL_PKR) : undefined,
      reminderTime: process.env.SETUP_REMINDER_TIME || '21:00',
      friend1: {
        displayName: process.env.SETUP_F1_NAME || 'Friend 1',
        username: process.env.SETUP_F1_USER!,
        password: process.env.SETUP_F1_PASS!,
        phone: process.env.SETUP_F1_PHONE || undefined,
      },
      friend2: {
        displayName: process.env.SETUP_F2_NAME || 'Friend 2',
        username: process.env.SETUP_F2_USER!,
        password: process.env.SETUP_F2_PASS!,
        phone: process.env.SETUP_F2_PHONE || undefined,
      },
    };
  } else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('=== Dosti Savings — Safe Web Account Setup (Exactly 2 Friends) ===\n');
    const groupName = (await prompt(rl, 'Group name [Dosti Savings]: ')) || 'Dosti Savings';
    const dailyTargetRaw = (await prompt(rl, 'Equal daily target per member in PKR [200]: ')) || '200';
    const goalRaw = await prompt(rl, 'Shared savings goal in PKR (optional, e.g. 100000): ');

    console.log('\n--- Friend 1 ---');
    const f1Name = await prompt(rl, 'Display name (e.g. Ali): ');
    const f1User = await prompt(rl, 'Username (e.g. ali): ');
    const f1Phone = await prompt(rl, 'WhatsApp phone E.164 (optional, press Enter to skip): ');
    rl.close();
    const f1Pass = await promptHidden('Password (min 8 chars, hidden): ');

    const rl2 = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('\n--- Friend 2 ---');
    const f2Name = await prompt(rl2, 'Display name (e.g. Bilal): ');
    const f2User = await prompt(rl2, 'Username (e.g. bilal): ');
    const f2Phone = await prompt(rl2, 'WhatsApp phone E.164 (optional, press Enter to skip): ');
    rl2.close();
    const f2Pass = await promptHidden('Password (min 8 chars, hidden): ');

    input = {
      groupName,
      dailyTargetPkr: Number(dailyTargetRaw),
      savingsGoalPkr: goalRaw ? Number(goalRaw) : undefined,
      reminderTime: '21:00',
      friend1: {
        displayName: f1Name,
        username: f1User,
        password: f1Pass,
        phone: f1Phone || undefined,
      },
      friend2: {
        displayName: f2Name,
        username: f2User,
        password: f2Pass,
        phone: f2Phone || undefined,
      },
    };
  }

  const result = await auth.setupTwoWebAccounts(input);
  console.log('\nWeb accounts configured securely (Argon2id hashed):');
  console.log(`  Group: ${result.groupName} (${result.groupId})`);
  for (const m of result.members) {
    console.log(`  Friend ${m.slotNumber}: ${m.displayName} (username: ${m.username})`);
  }
  console.log('\nBoth friends can now sign in at your Dosti Savings web URL.');
}

main()
  .catch((err) => {
    console.error('Setup failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(async () => {
    await disconnectPrisma();
  });

