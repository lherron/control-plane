import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AuthOptions = {
	allowQueryToken?: boolean;
};

export function sendUnauthorized(res: Response): Response {
	return res.status(401).json({ error: 'unauthorized' });
}

function resolveAuthToken(req: Request, options?: AuthOptions): string | undefined {
	const headerToken = req.header('x-cp-token');
	if (headerToken) return headerToken;
	if (options?.allowQueryToken) {
		const queryToken = req.query.token;
		if (typeof queryToken === 'string') return queryToken;
	}
	return undefined;
}

export function isAuthorized(req: Request, authToken: string, options?: AuthOptions): boolean {
	const token = resolveAuthToken(req, options);
	return Boolean(token && token === authToken);
}

export function requireAuth(authToken: string, options?: AuthOptions): RequestHandler {
	return (req: Request, res: Response, next: NextFunction) => {
		if (!isAuthorized(req, authToken, options)) {
			sendUnauthorized(res);
			return;
		}
		next();
	};
}

export function authorizeRequest(
	req: Request,
	res: Response,
	authToken: string,
	options?: AuthOptions,
): boolean {
	if (!isAuthorized(req, authToken, options)) {
		sendUnauthorized(res);
		return false;
	}
	return true;
}
