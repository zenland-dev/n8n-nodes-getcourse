import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { jsonParse, NodeOperationError } from 'n8n-workflow';

import { toItems } from '../../helpers/request';
import { unknownOperation } from '../../../../../utils/router';
import { techApiRequest } from '../../transport';

const showFor = (operations: string[], extra: IDataObject = {}): INodeProperties['displayOptions'] => ({
	show: { resource: ['custom'], operation: operations, ...extra },
});

/**
 * Any Tech API method, named by its path.
 *
 * The credential has no `authenticate` block on purpose (see the credential class
 * and AGENTS.md), so n8n does not offer it inside an HTTP Request node, and that
 * is what people reach for when an operation is missing. This is the same thing
 * kept on a short lead: the method is GET or POST, the path is a path and nothing
 * else, and the host and the `/pl/api/v1` prefix come from the credential exactly
 * as for every other operation — so the key can only ever travel to the account
 * it belongs to.
 */
export const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'request',
		displayOptions: { show: { resource: ['custom'] } },
		options: [
			{
				name: 'Make an API Call',
				value: 'request',
				action: 'Make an API call',
				description:
					'Вызвать любой метод Tech API по его пути — для того, чего нет среди операций. The node adds the key and sends the request to the account address in the credential, never anywhere else.',
			},
		],
	},
	{
		displayName: 'Method',
		name: 'method',
		type: 'options',
		default: 'GET',
		displayOptions: showFor(['request']),
		options: [
			{ name: 'GET', value: 'GET', description: 'Чтение — the Tech API reads with GET' },
			{ name: 'POST', value: 'POST', description: 'Запись — every Tech API write is a POST' },
		],
		description: 'HTTP-метод, как он указан у метода в справочнике Tech API',
	},
	{
		displayName: 'Endpoint',
		name: 'endpoint',
		type: 'string',
		default: '',
		required: true,
		placeholder: '/offer/get-offers',
		displayOptions: showFor(['request']),
		description:
			'Путь метода из справочника Tech API — то, что стоит после /pl/api/v1. A full URL is refused: the address always comes from the credential.',
	},
	{
		displayName: 'Query Parameters',
		name: 'queryParameters',
		type: 'json',
		default: '{}',
		displayOptions: showFor(['request']),
		description:
			'Параметры строки запроса объектом JSON, например {"limit": 100, "offset": 0}. An array goes out as key[]=1&key[]=2, the form GetCourse reads.',
	},
	{
		displayName: 'Body',
		name: 'body',
		type: 'json',
		default: '{}',
		displayOptions: showFor(['request'], { method: ['POST'] }),
		description: 'Тело запроса объектом JSON, as the API reference shows it for this method',
	},
	{
		displayName: 'Full Response',
		name: 'fullResponse',
		type: 'boolean',
		default: false,
		displayOptions: showFor(['request']),
		description:
			'Whether to return the whole answer — status, message, code, errors and data — as one item, instead of data split into items',
	},
];

const API_PREFIX = /^\/pl\/api\/v1(?=\/|$)/i;
const SEGMENT = /^[A-Za-z0-9_.~-]+$/;

/**
 * The path as the transport may append it to `/pl/api/v1`, or why it may not be.
 *
 * Axios, under n8n's request helper, ignores `baseURL` when the path is absolute —
 * and `//host/x` counts as absolute — so this is what keeps the key on the
 * account's own host. A path pasted with the `/pl/api/v1` prefix, or without its
 * leading slash, is forgiven; anything carrying a scheme, a host, a query, a
 * fragment, a `.` or `..` segment or an escaped character is not.
 */
export function techEndpoint(raw: string): { path: string } | { refusal: string } {
	let path = raw.trim();

	if (path === '') return { refusal: 'No endpoint given' };
	if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//') || path.startsWith('\\')) {
		return { refusal: 'Give the path only, not a URL' };
	}
	if (/[?#]/.test(path)) return { refusal: 'Put query parameters under Query Parameters, not in the path' };

	if (!path.startsWith('/')) path = `/${path}`;
	path = path.replace(API_PREFIX, '');

	const segments = path.split('/').slice(1);
	if (segments.length === 0 || segments.some((s) => !SEGMENT.test(s) || s === '.' || s === '..')) {
		return { refusal: `"${raw.trim()}" is not a Tech API path` };
	}

	return { path: `/${segments.join('/')}` };
}

/** A JSON parameter as an object, or an error naming the parameter. */
function jsonObject(this: IExecuteFunctions, name: string, label: string, itemIndex: number): IDataObject {
	const raw = this.getNodeParameter(name, itemIndex, {}) as unknown;
	let value: unknown = raw;

	if (typeof raw === 'string') {
		const text = raw.trim();
		if (text === '') return {};
		try {
			value = jsonParse(text);
		} catch {
			throw new NodeOperationError(this.getNode(), `${label} is not valid JSON`, { itemIndex });
		}
	}

	if (value === null || value === undefined) return {};
	if (typeof value !== 'object' || Array.isArray(value)) {
		throw new NodeOperationError(this.getNode(), `${label} must be a JSON object`, {
			description: 'Write it as {"name": value}, one key per parameter.',
			itemIndex,
		});
	}

	return value as IDataObject;
}

async function request(this: IExecuteFunctions, itemIndex: number): Promise<INodeExecutionData[]> {
	const method = String(this.getNodeParameter('method', itemIndex, 'GET')).toUpperCase();
	if (method !== 'GET' && method !== 'POST') {
		throw new NodeOperationError(this.getNode(), `The Tech API takes GET and POST, not ${method}`, {
			itemIndex,
		});
	}

	const endpoint = techEndpoint(String(this.getNodeParameter('endpoint', itemIndex, '') ?? ''));
	if ('refusal' in endpoint) {
		throw new NodeOperationError(this.getNode(), endpoint.refusal, {
			description:
				'Endpoint is the method path from the Tech API reference, the part after /pl/api/v1 — for example /offer/get-offers. The account address comes from the credential.',
			itemIndex,
		});
	}

	const qs = jsonObject.call(this, 'queryParameters', 'Query Parameters', itemIndex);
	const body = method === 'POST' ? jsonObject.call(this, 'body', 'Body', itemIndex) : undefined;
	const fullResponse = this.getNodeParameter('fullResponse', itemIndex, false) === true;

	const data = (await techApiRequest.call(
		this,
		method as IHttpRequestMethods,
		endpoint.path,
		body,
		qs,
		{ fullResponse, arrayFormat: 'brackets' },
	)) as unknown;

	if (fullResponse) return [{ json: data as IDataObject }];

	return toItems(data).map((json) => ({ json }));
}

export async function execute(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	switch (operation) {
		case 'request':
			return await request.call(this, itemIndex);
		default:
			throw unknownOperation.call(this, 'custom API call', operation, itemIndex);
	}
}
