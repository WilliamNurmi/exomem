import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export const start = async (): Promise<void> => {
  // eslint-disable-next-line no-console
  console.log('Exomem backend starting...');

  try {
    await prisma.$connect();
    // eslint-disable-next-line no-console
    console.log('✅ Successfully connected to the exomem database.');
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('❌ Failed to connect to the exomem database:', error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

if (require.main === module) {
  void start();
} 