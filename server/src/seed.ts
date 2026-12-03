import path from 'path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import prisma, { setDbConnected } from './config/prisma';
import { importDiskDataToDb, importSiteVideos, migrateFeedbackVideos, migrateBookingTypes } from './store/importToDb';
import { findFfmpeg } from './services/media';

dotenv.config();

/**
 * Create the admin user from ADMIN_EMAIL / ADMIN_PASSWORD (never a hardcoded default),
 * and keep its password in sync with the environment: .env is the only place the admin
 * password is managed, so changing ADMIN_PASSWORD and restarting the app takes effect.
 */
const seedAdmin = async () => {
  const adminEmail = (process.env.ADMIN_EMAIL || '').toLowerCase().trim();
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  if (!adminEmail || !adminPassword) {
    console.log('ℹ️  ADMIN_EMAIL / ADMIN_PASSWORD not set — skipping admin seed.');
    return;
  }
  const existing = await prisma.user.findUnique({ where: { email: adminEmail } });
  if (!existing) {
    await prisma.user.create({
      data: {
        name: process.env.ADMIN_NAME || 'Admin',
        email: adminEmail,
        password: await bcrypt.hash(adminPassword, 12),
        role: 'admin',
      },
    });
    console.log(`👤 Admin user seeded: ${adminEmail}`);
    return;
  }
  const matches = /^\$2[aby]\$\d{2}\$/.test(existing.password)
    ? await bcrypt.compare(adminPassword, existing.password)
    : existing.password === adminPassword;
  if (!matches) {
    await prisma.user.update({
      where: { id: existing.id },
      data: { password: await bcrypt.hash(adminPassword, 12), role: 'admin' },
    });
    console.log(`🔑 Admin password updated from ADMIN_PASSWORD: ${adminEmail}`);
  }
};

/**
 * Runs on server start when the database is online: ensures the admin user
 * exists and copies JSON-file data into any EMPTY tables (no duplicates).
 * Videos are not processed here (slow) — use `npm run seed` for that.
 */
export const seedInitialData = async () => {
  try {
    await seedAdmin();
    const summary = await importDiskDataToDb({ withMedia: false });
    const imported = Object.entries(summary).filter(([, v]) => !v.includes('skipped'));
    if (imported.length) console.log('📦 Imported JSON data into the database:', Object.fromEntries(imported));
    const migrated = await migrateBookingTypes();
    if (migrated) console.log(`🔀 Marked ${migrated} existing booking(s) as online consultations`);
  } catch (error) {
    console.error('❌ Error seeding initial data:', error);
  }
};

/**
 * `npm run seed` — full import into the database, INCLUDING videos:
 *  - all JSON data (doctors, services, FAQs, testimonials, appointments, feedback)
 *  - booking photo attachments → media table
 *  - patient review videos (downloaded, compressed) → media table
 *  - website testimonial videos (client/public/assets) compressed → media table
 */
if (require.main === module) {
  (async () => {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      setDbConnected(true);
      console.log('✅ Connected to the database\n');

      await seedAdmin();
      const summary = await importDiskDataToDb({ withMedia: true });
      console.log('\nData import:');
      for (const [k, v] of Object.entries(summary)) console.log(`  ${k.padEnd(13)} ${v}`);

      if (await findFfmpeg()) {
        const fb = await migrateFeedbackVideos();
        console.log(`\nPatient review videos: ${fb.moved} compressed & stored in DB, ${fb.missing} no longer exist (links cleared)`);
        const videos = await importSiteVideos(path.join(__dirname, '../../client/public/assets'));
        if (videos.length) {
          console.log('\nWebsite videos:');
          videos.forEach((v) => console.log(`  ${v}`));
        }
      } else {
        console.log(
          '\n⏭️  Videos skipped: FFmpeg is not installed, and videos must be compressed before going into the database.\n' +
            '   Install it (e.g. `npm install ffmpeg-static` in /server, or `winget install Gyan.FFmpeg`), then run `npm run seed` again.\n' +
            '   Re-running is safe: existing data is never duplicated.'
        );
      }

      const media = await prisma.media.aggregate({ _count: true, _sum: { size: true, originalSize: true } });
      const mb = (n: number | null) => ((n || 0) / 1048576).toFixed(1);
      console.log(`\nMedia table: ${media._count} files, ${mb(media._sum.size)}MB stored (originals ${mb(media._sum.originalSize)}MB)`);
    } catch (err) {
      console.error('❌ Seed failed:', err);
      process.exitCode = 1;
    } finally {
      await prisma.$disconnect();
    }
  })();
}
