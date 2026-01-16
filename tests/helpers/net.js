import net from 'node:net';

const DEFAULT_BIND_HOST = process.env.CP_BIND_HOST || process.env.CP_HOST || '127.0.0.1';
const FALLBACK_BIND_HOST = '0.0.0.0';

const resolveClientHost = (bindHost) => {
	if (process.env.CP_CLIENT_HOST) return process.env.CP_CLIENT_HOST;
	if (bindHost === FALLBACK_BIND_HOST) return '127.0.0.1';
	return bindHost || '127.0.0.1';
};

const isEperm = (err) => {
	return (
		typeof err === 'object' &&
		err !== null &&
		'code' in err &&
		typeof err.code === 'string' &&
		err.code === 'EPERM'
	);
};

const listenForPort = async (bindHost) => {
	return await new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on('error', reject);
		srv.listen(0, bindHost, () => {
			const addr = srv.address();
			if (!addr || typeof addr === 'string') return reject(new Error('Failed to get port'));
			srv.close((err) => (err ? reject(err) : resolve(addr.port)));
		});
	});
};

export async function reserveTestPort() {
	try {
		const port = await listenForPort(DEFAULT_BIND_HOST);
		return { port, bindHost: DEFAULT_BIND_HOST, clientHost: resolveClientHost(DEFAULT_BIND_HOST) };
	} catch (err) {
		if (DEFAULT_BIND_HOST === '127.0.0.1' && isEperm(err)) {
			const port = await listenForPort(FALLBACK_BIND_HOST);
			return {
				port,
				bindHost: FALLBACK_BIND_HOST,
				clientHost: resolveClientHost(FALLBACK_BIND_HOST),
			};
		}
		throw err;
	}
}

export async function getFreePort(bindHost = DEFAULT_BIND_HOST) {
	return await listenForPort(bindHost);
}

export function getClientHost(bindHost = DEFAULT_BIND_HOST) {
	return resolveClientHost(bindHost);
}
