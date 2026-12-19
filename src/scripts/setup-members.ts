import { isWhatsAppConfigured, loadEnv } from '../config/env';
import { disconnectPrisma, getPrisma } from '../db/client';
import { RegistrationService } from '../services/registration.service';
import { MetaWhatsAppClient } from '../services/whatsapp.service';
import { maskPhone } from '../utils/phone';

async function main() {
  const env = loadEnv();

  if (!env.FRIEND_1_PHONE || !env.FRIEND_2_PHONE) {
    throw new Error('Set FRIEND_1_PHONE and FRIEND_2_PHONE in .env using international E.164 format (e.g. +923001234567).');
  }

  const prisma = getPrisma();
  const registration = new RegistrationService(prisma);

  const result = await registration.setupTwoMembers({
    groupName: env.GROUP_NAME,
    friend1Name: env.FRIEND_1_NAME,
    friend1Phone: env.FRIEND_1_PHONE,
    friend2Name: env.FRIEND_2_NAME,
    friend2Phone: env.FRIEND_2_PHONE,
    dailyTargetPkr: env.DEFAULT_DAILY_TARGET_PKR,
    reminderTime: env.DEFAULT_REMINDER_TIME,
  });

  console.log('Dosti Savings group initialized:');
  console.log(`  Group ID: ${result.groupId}`);
  console.log(`  Status: ${result.groupStatus}`);
  console.log(`  Daily target per member: ${result.dailyTargetPkr}`);
  console.log(`  Default reminder: ${result.reminderTime} PKT`);
  for (const m of result.members) {
    console.log(`  Member ${m.slotNumber}: ${m.displayName} (${maskPhone(m.phoneE164)}) — ${m.status}`);
  }

  if (isWhatsAppConfigured(env)) {
    const whatsapp = new MetaWhatsAppClient(env);
    for (const m of result.members) {
      if (m.status === 'ACTIVE') continue;
      try {
        await whatsapp.sendInteractiveButtons({
          toWaId: m.waId,
          headerText: 'Dosti Savings Setup',
          bodyText:
            `Assalam-o-Alaikum ${m.displayName}!\n` +
            `You are registered for *Dosti Savings*.\n` +
            `Equal daily target: ${result.dailyTargetPkr} per member.\n\n` +
            `Tap below (or reply /confirm) to confirm registration.`,
          buttons: [{ id: 'reg:confirm', title: 'Confirm Join' }],
        });
        console.log(`  Sent WhatsApp confirmation invite to Member ${m.slotNumber}`);
      } catch (err) {
        console.warn(
          `  Could not send WhatsApp invite to Member ${m.slotNumber}: ${
            err instanceof Error ? err.message : 'unknown error'
          }`
        );
      }
    }
  } else {
    console.log(
      '  Note: WhatsApp API credentials not set yet. Once configured, each friend can message /confirm to activate.'
    );
  }
}

main()
  .catch((err) => {
    console.error('Setup failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(async () => {
    await disconnectPrisma();
  });

