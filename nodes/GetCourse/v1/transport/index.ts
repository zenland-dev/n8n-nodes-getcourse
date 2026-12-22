import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IPollFunctions,
	IWebhookFunctions,
} from 'n8n-workflow';
import { NodeOperationError, randomInt, sleep } from 'n8n-workflow';

import { accountBaseUrl } from '../../../../credentials/accountAddress';
import { cached } from '../../../../utils/cache';
import { extractRetryAfterMs, extractStatusCode } from '../../../../utils/httpError';
import { acquireSlot } from '../../../../utils/rateLimiter';
import type { TechApiEnvelope } from '../helpers/errors';
import { envelopeError, toTechApiError } from '../helpers/errors';

/** Every context this node makes API calls from. */
export type GetCourseContext =
	| IExecuteFunctions
	| ILoadOptionsFunctions
	| IHookFunctions
	| IWebhookFunctions
	| IPollFunctions;

export const CREDENTIAL_NAME = 'getCourseTechApi';

/** Everything under the Tech API lives below this prefix. */
const API_PREFIX = '/pl/api/v1';

/** Server errors worth a second try, but only for reads. */
const RETRYABLE_READ_STATUSES = new Set([500, 502, 503, 504]);

export interface TechRequestOptions {
	/** Return the whole `{ status, message, code, errors, data }` envelope. */
	fullResponse?: boolean;
	/** Total attempts, including the first one. */
	maxAttempts?: number;
	/** Extra headers, merged last. */
	headers?: IDataObject;
	/**
	 * How an array in the query is spelled. The mailing reads take `ids[]=1&ids[]=2`
	 * and answer 500 to `ids=1,2` and to a repeated `ids`.
	 */
	arrayFormat?: IHttpRequestOptions['arrayFormat'];
	/** A body sent as bytes, e.g. a form with files, instead of the JSON body. */
	rawBody?: { data: Buffer; contentType: string };
}

interface AccountConnection {
	baseUrl: string;
	requestsPerSecond: number;
	credentialId: string;
	authorization: string;
}

async function resolveAccount(this: GetCourseContext): Promise<AccountConnection> {
	const credentials = await this.getCredentials(CREDENTIAL_NAME);

	// Rebuilt from the address fields rather than taken as typed: the dropdown is
	// only an editor hint, and stored values reach us through the expression
	// engine. An unusable address yields '' and fails here instead of sending the
	// token somewhere unintended.
	const baseUrl = accountBaseUrl(credentials);

	if (baseUrl === '') {
		throw new NodeOperationError(
			this.getNode(),
			'The GetCourse credential has no usable account address',
			{
				description:
					'Open the credential and fill in the account address — either the subdomain, for example myschool.getcourse.ru, or the school domain.',
			},
		);
	}

	// Built here rather than by the credential's `authenticate` block, which the
	// credential deliberately does not have: declaring one makes n8n offer this
	// credential inside an HTTP Request node and inject its domain-restriction
	// field, and pinning that field to `none` is what used to refuse the
	// credential's own Test button. See the comment on the credential class.
	const developerKey = String(credentials.developerApiKey ?? '').trim();

	if (developerKey === '') {
		throw new NodeOperationError(this.getNode(), 'The GetCourse credential has no developer key', {
			description:
				'The Tech API is reached with two keys joined by an underscore, and only the school key is in this credential. Open it and fill in the Developer Key — the one issued at getcourse.ru/issuedeveloperkey. Without it this node cannot make a request; the GetCourse Legacy node works on the school key alone.',
		});
	}

	const schoolKey = String(credentials.schoolApiKey ?? '').trim();

	return {
		baseUrl,
		requestsPerSecond: Number(credentials.requestsPerSecond) || 5,
		credentialId: this.getNode().credentials?.[CREDENTIAL_NAME]?.id ?? 'unbound',
		authorization: `Bearer ${developerKey}_${schoolKey}`,
	};
}

/** Waits 1s, 2s, 4s… with jitter, or honours `Retry-After` when one is sent. */
function backoffDelay(attempt: number, error: unknown): number {
	const advertised = extractRetryAfterMs(error);
	if (advertised !== undefined) return Math.min(advertised, 60_000);

	return Math.min(2 ** (attempt - 1) * 1000, 16_000) + randomInt(250);
}

/**
 * One request against the GetCourse Tech API, rate-limited and retried.
 *
 * The return type is deliberately loose: an endpoint may answer with one object,
 * an array, or nothing at all, and every caller narrows it on the spot.
 *
 * 429 is retried for every method — the request is rejected before it touches
 * any data, so replaying a write is safe. Server errors are retried for reads
 * only, because a 504 on a write may well have been applied.
 */
export async function techApiRequest(
	this: GetCourseContext,
	method: IHttpRequestMethods,
	endpoint: string,
	body?: IDataObject,
	qs?: IDataObject,
	options: TechRequestOptions = {},
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous by design
): Promise<any> {
	const account = await resolveAccount.call(this);

	const url = `${account.baseUrl}${API_PREFIX}${endpoint}`;

	const requestOptions: IHttpRequestOptions = {
		method,
		baseURL: `${account.baseUrl}${API_PREFIX}`,
		url: endpoint,
		json: true,
		returnFullResponse: true,
		// A GetCourse account can force a redirect from its platform address to a
		// domain of its own, and then serves the API only on that domain. Following
		// the redirect would hand the bearer token to the other host and, on a POST,
		// arrive there without a body. Refusing and naming the target turns a whole
		// class of confusing failures into one sentence.
		disableFollowRedirect: true,
		// Statuses are read below rather than thrown, so that a 403's own envelope
		// can be reported instead of the transport's guess at what 403 means.
		ignoreHttpStatusErrors: true,
	};

	requestOptions.headers = { Authorization: account.authorization, ...options.headers };
	if (body !== undefined) requestOptions.body = body;

	// With `json` on, n8n would encode the bytes as JSON. Off, the answer arrives
	// as text and is parsed below.
	const rawBody = options.rawBody;
	if (rawBody !== undefined) {
		requestOptions.body = rawBody.data;
		requestOptions.json = false;
		requestOptions.encoding = 'text';
		requestOptions.headers = { ...requestOptions.headers, 'Content-Type': rawBody.contentType };
	}

	const query = compactQuery(qs);
	if (Object.keys(query).length > 0) requestOptions.qs = query;
	if (options.arrayFormat !== undefined) requestOptions.arrayFormat = options.arrayFormat;

	const maxAttempts = options.maxAttempts ?? 4;

	for (let attempt = 1; ; attempt++) {
		await acquireSlot(`${account.baseUrl}|tech`, account.requestsPerSecond, 1000);

		let response: IDataObject;

		try {
			// `httpRequest`, not `httpRequestWithAuthentication`: the credential has no
			// `authenticate` block to apply, and the bearer is already on the request.
			response = (await this.helpers.httpRequest(requestOptions)) as IDataObject;
		} catch (error) {
			// Status errors are switched off above, so anything here is a transport
			// failure: DNS, TLS, a reset connection.
			if (attempt < maxAttempts) {
				await sleep(backoffDelay(attempt, error));
				continue;
			}

			throw toTechApiError(this.getNode(), error, extractStatusCode(error));
		}

		const status = Number(response.statusCode);

		assertNoRedirect.call(this, response, url);

		const answer = rawBody === undefined ? response.body : parsedText(response.body);
		const envelope = readEnvelope.call(this, answer, url, status);

		if (status === 429 || (method === 'GET' && RETRYABLE_READ_STATUSES.has(status))) {
			if (attempt < maxAttempts) {
				await sleep(backoffDelay(attempt, { response }));
				continue;
			}
		}

		// Two independent verdicts, and either can be the failure: the envelope's own
		// flag, and the HTTP status. Several endpoints answer 200 with the flag off.
		if (envelope.status === false || status >= 400) {
			throw toTechApiError(this.getNode(), envelopeError(this.getNode(), envelope), status);
		}

		return options.fullResponse === true ? envelope : envelope.data;
	}
}

/** JSON that arrived as text; text that is not JSON stays text for the caller to refuse. */
function parsedText(body: unknown): unknown {
	if (typeof body !== 'string') return body;
	try {
		return JSON.parse(body) as unknown;
	} catch {
		return body;
	}
}

/**
 * Refuses to follow a redirect, and says where it pointed.
 *
 * The symptom without this is a 403 blamed on the developer key, because the
 * redirect target answers the bearer token with its own login page.
 */
function assertNoRedirect(this: GetCourseContext, response: IDataObject, url: string): void {
	const status = Number(response.statusCode);
	if (!Number.isFinite(status) || status < 300 || status >= 400) return;

	const headers = (response.headers ?? {}) as IDataObject;
	const location = String(headers.location ?? headers.Location ?? '').trim();
	const host = location === '' ? '' : location.replace(/^https?:\/\//i, '').split('/')[0];

	throw new NodeOperationError(
		this.getNode(),
		'The GetCourse account redirects API calls elsewhere',
		{
			description:
				`${url} answered ${status}${host === '' ? '' : ` and pointed at ${host}`}. An account that ` +
				'force-redirects its GetCourse address to its own domain serves the API only on that domain. ' +
				`Set the credential to Custom Domain${host === '' ? '' : ` and enter ${host}`}. The redirect ` +
				'was not followed: it would have sent the developer key to the other host.',
		},
	);
}

/**
 * Insists that the answer really is the Tech API's envelope.
 *
 * `{ status, message, code, errors, data }` is what almost every response looks
 * like, and rejecting anything without a `status` is what stops a login page
 * from becoming an empty result: such a body has no `status`, so nothing is
 * false, and `data` is simply undefined.
 *
 * `POST /set-uri` is the exception, and it is not a small one — it is the call
 * the trigger node makes to subscribe and unsubscribe. It answers
 * `{"success":"OK"}` and nothing else: no `status`, no `data`, no `code`. Held
 * to the rule above it throws, so activating a GetCourse Trigger failed with a
 * message blaming a custom domain or a proxy, and deactivating it failed the
 * same way — leaving a subscription that could not be removed through the node.
 * Its failures come back differently again: a missing `uri` answers HTTP 400
 * with `{"name":"Bad Request","message":"","code":0,"status":400}`, where
 * `status` is the HTTP code as a *number* rather than the usual boolean, which
 * the caller's `status === false` check correctly declines to read as success
 * and the HTTP status catches instead.
 */
export function readEnvelope(
	this: GetCourseContext,
	body: unknown,
	url: string,
	status: number,
): TechApiEnvelope {
	const isObject = body !== null && typeof body === 'object' && !Array.isArray(body);

	if (isObject && 'status' in body) return body as TechApiEnvelope;

	// `success` is `"OK"` on every accepted call. Nothing else has been seen in
	// that field, so anything else is treated as a refusal rather than guessed at.
	if (isObject && 'success' in body) {
		const { success: flag, ...rest } = body as IDataObject;
		const ok = flag === true || flag === 1 || String(flag).trim().toUpperCase() === 'OK';

		// `GET /list-uri` answers in the same shape, with its list beside the flag:
		// `{success, unsubscribed, not_found, hooks}`. Whatever stands there is the
		// answer. `set-uri` has nothing beside it and keeps answering `data: []`.
		const data = Object.keys(rest).length > 0 ? rest : [];

		return { status: ok, message: ok ? '' : String(flag), code: status, errors: [], data };
	}

	const text = String(body ?? '').trim();

	// A path GetCourse has no method for answers 404 with a page of its own rather
	// than the envelope. Only Custom API Call can send such a path on purpose, so
	// it is named as a path problem first.
	if (status === 404) {
		throw new NodeOperationError(this.getNode(), 'GetCourse has no API method at this path', {
			description:
				`${url} answered 404 outside the API's own format. Check the path against the Tech API ` +
				'reference — in Custom API Call it is the part after /pl/api/v1. If every operation fails ' +
				'this way, the account may serve the API on a domain of its own.',
		});
	}

	throw new NodeOperationError(
		this.getNode(),
		'GetCourse answered with something other than API data',
		{
			description:
				`${url} answered ${status} with ${text === '' ? 'an empty body' : 'a body carrying neither a status nor a success field'}. ` +
				'Tech API responses carry one or the other, so this is not the API answering — the usual cause is an ' +
				'account that serves it on its own domain, or a proxy in front of n8n.',
		},
	);
}

/**
 * A GET whose result is shared between dropdowns for a minute.
 *
 * Keyed on the credential rather than the account: two credentials pointed at
 * one school can carry different developer keys and so may see different data.
 */
export async function techApiCachedRequest(
	this: GetCourseContext,
	endpoint: string,
	qs: IDataObject = {},
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see techApiRequest
): Promise<any> {
	const credentialId = this.getNode().credentials?.[CREDENTIAL_NAME]?.id ?? 'unbound';
	const key = `tech|${credentialId}|${endpoint}|${JSON.stringify(qs)}`;

	return await cached(
		key,
		async () => await techApiRequest.call(this, 'GET', endpoint, undefined, qs),
	);
}

export interface PagingOptions {
	/** Rows to return at most; left out, the walk runs to the end of the list. */
	limit?: number;
	/** Rows asked for per request. */
	pageSize?: number;
	/** Rows to skip before the first one returned. */
	offset?: number;
	/**
	 * Applied to each row as its page arrives, so only what it returns is kept.
	 * Trimming after the walk would hold every full row in memory first.
	 */
	mapRow?: (row: IDataObject) => IDataObject;
	/** Runaway guard; see the loop. */
	maxPages?: number;
}

/**
 * Walks an endpoint that pages with `limit` and `offset`.
 *
 * The Tech API reports no total and no "next" marker, so the only end signal is
 * a page shorter than asked for — which also means a page that happens to be
 * exactly `pageSize` long costs one extra request to discover the end.
 *
 * Until 0.5.0 the walk stopped with an error after 500 pages, which at 100 rows
 * a page made 50 000 the most any list could hold — and a large school has more
 * offers than that. The guard that replaced it looks for the failure it was
 * really there for, a server that ignores `offset` and answers the first page
 * forever, and the page ceiling is left only as a last resort.
 */
export async function techApiRequestAllItems(
	this: GetCourseContext,
	endpoint: string,
	qs: IDataObject = {},
	options: PagingOptions = {},
): Promise<IDataObject[]> {
	const pageSize = Math.max(1, Math.floor(options.pageSize ?? 100));
	const start = Math.max(0, Math.floor(options.offset ?? 0));
	const maxPages = options.maxPages ?? 20_000;
	const rows: IDataObject[] = [];
	let previousHead: string | undefined;

	for (let page = 0; ; page++) {
		// Reaching the ceiling means the answer is incomplete, and returning it as
		// though it were the whole list is the one outcome worth refusing: a workflow
		// that reconciles against a truncated list deletes what it could not see.
		if (page >= maxPages) {
			throw new NodeOperationError(this.getNode(), `More than ${rows.length} rows to read`, {
				description:
					`${endpoint} is still returning rows after ${maxPages} pages. Read it in parts with ` +
					'Return All off, a Limit and an Offset — this node will not hand back a silently ' +
					'shortened list.',
			});
		}

		const wanted =
			options.limit === undefined ? pageSize : Math.min(pageSize, options.limit - rows.length);
		if (wanted <= 0) break;

		const offset = start + page * pageSize;
		const batch = (await techApiRequest.call(this, 'GET', endpoint, undefined, {
			...qs,
			limit: wanted,
			offset,
		})) as IDataObject[] | undefined;

		if (!Array.isArray(batch) || batch.length === 0) break;

		// A page that opens with the same row as the one before means the offset was
		// not applied, and the walk would collect that page until the ceiling.
		const head = JSON.stringify(batch[0]);
		if (head === previousHead) {
			throw new NodeOperationError(this.getNode(), 'GetCourse answered the same page twice', {
				description:
					`${endpoint} returned the same first row at offset ${offset} as at the offset before, ` +
					'so it is not moving through the list. The rows read so far were not returned: they ' +
					'would be a partial list presented as a whole one.',
			});
		}
		previousHead = head;

		for (const row of batch) rows.push(options.mapRow === undefined ? row : options.mapRow(row));

		if (batch.length < wanted) break;
	}

	return options.limit === undefined ? rows : rows.slice(0, options.limit);
}

/** Drops query keys the user left blank; an empty filter is not a filter. */
export function compactQuery(input?: IDataObject): IDataObject {
	const output: IDataObject = {};

	for (const [key, value] of Object.entries(input ?? {})) {
		if (value === undefined || value === null || value === '') continue;
		if (Array.isArray(value) && value.length === 0) continue;
		output[key] = value;
	}

	return output;
}
