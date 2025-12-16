import { startBot } from '@rex/bot';
import { config as loadDotenv } from 'dotenv';

export async function startCommand(): Promise<void> {
	// Load .env file
	loadDotenv();

	console.log('Starting Rex bot...');
	console.log(`  State dir: ${process.env.REX_STATE_DIR || './state'}`);
	console.log(`  Bot port:  ${process.env.REX_BOT_PORT || '7420'}`);

	try {
		await startBot();
	} catch (error) {
		console.error('Failed to start bot:', error);
		process.exit(1);
	}
}
