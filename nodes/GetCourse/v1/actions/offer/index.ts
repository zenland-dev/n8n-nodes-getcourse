import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { offsetOption, returnAllProperties } from '../../descriptions/common';
import { offsetValue, toItems } from '../../helpers/request';
import { unknownOperation } from '../../../../../utils/router';
import { techApiRequest, techApiRequestAllItems } from '../../transport';

const showFor = (operations: string[]): INodeProperties['displayOptions'] => ({
	show: { resource: ['offer'], operation: operations },
});

/** The two listings take the same pair of parameters and nothing else. */
const LISTS = ['getMany', 'getManyTags'];

/**
 * Предложения — what an order is actually for.
 *
 * Read-only, and not by omission: the Tech API has no way to create, price or
 * retire an offer, so all three operations are GETs. What they are for is the
 * join a workflow keeps needing — an order names an offer, an offer names its
 * products and its training, and nothing else in the API connects the two.
 */
export const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getMany',
		displayOptions: { show: { resource: ['offer'] } },
		options: [
			{
				name: 'Get',
				value: 'get',
				action: 'Get an offer',
				description: 'Информация по предложению — цена, НДС, продукты и теги',
			},
			{
				name: 'Get Many',
				value: 'getMany',
				action: 'Get many offers',
				description:
					'Информация по всем предложениям, от старых к новым по ID. The API has no filters and reports no total, so Return All walks the whole list until a short page comes back. On a large school use Options: Fields keeps only the keys you need, and Offset with a Limit reads the list in parts.',
			},
			{
				name: 'Get Many Tags',
				value: 'getManyTags',
				action: 'Get many offer tags',
				description:
					'Список предложений и их тегов. One row per offer, holding the tag names and no IDs — far cheaper than reading every offer when the tags are all that matter.',
			},
		],
	},
	{
		displayName:
			'Предложение приходит целиком, частичного ответа у метода нет. Ставка НДС — vat: none, vat0, vat5, vat7, vat10, vat22; тип продукта — products[].type: simple, training, groups, promo_code, user_balance, virtual_balance, и вложенные training и stream заполнены только у продуктов типа training. Теги предложения — это объект вида {"1": "Программирование"}, а не массив, и это единственное место в API, где виден ID тега; params спецификация объявляет объектом, хотя в собственном примере он пустой массив, так что читать его надо с оглядкой на обе формы.',
		name: 'offerShapeNotice',
		type: 'notice',
		default: '',
		displayOptions: showFor(['get', 'getMany']),
	},
	{
		displayName: 'Offer Name or ID',
		name: 'offerId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getOffers' },
		default: '',
		required: true,
		displayOptions: showFor(['get']),
		description:
			'Предложение, о котором нужны данные. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	...returnAllProperties(showFor(LISTS)),
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: showFor(LISTS),
		options: [
			{
				displayName: 'Fields',
				name: 'fields',
				type: 'string',
				default: '',
				placeholder: 'ID,title,price,currency,tags',
				displayOptions: { show: { '/operation': ['getMany'] } },
				description:
					'Какие поля предложения оставить в выводе, через запятую, в любом регистре. Each offer is trimmed as soon as its page arrives, so a long list does not hold every offer whole — products and params make up most of an offer. Name ID too if you need it; empty keeps every field.',
			},
			offsetOption('предложений'),
		],
	},
];

/** `GET /offer/get-offer-by-id` — one offer, which the API still wraps in an array. */
async function getOffer(this: IExecuteFunctions, itemIndex: number): Promise<INodeExecutionData[]> {
	const offerId = String(this.getNodeParameter('offerId', itemIndex, '') ?? '').trim();

	if (offerId === '') {
		throw new NodeOperationError(this.getNode(), 'No offer named', {
			description: 'Pick an offer from the list, or give its numeric ID.',
			itemIndex,
		});
	}

	const data = (await techApiRequest.call(this, 'GET', '/offer/get-offer-by-id', undefined, {
		offerId: Number(offerId),
	})) as unknown;

	// The response is an array even though the request names a single offer, so the
	// one record arrives as data[0]. An unknown ID is a documented 404 rather than an
	// empty array — if an empty one does arrive, no items is the honest answer to it.
	const rows = Array.isArray(data) ? (data as IDataObject[]) : toItems(data, {});

	return rows.map((row) => ({ json: row }));
}

const LIST_ENDPOINTS: Record<string, string> = {
	getMany: '/offer/get-offers',
	getManyTags: '/offer/get-offers-tags',
};

/**
 * The two listings, walked page by page.
 *
 * Both take `limit` and `offset` and nothing else — no filter of any kind — and
 * neither reports a total, so the only end-of-list signal is a page that comes
 * back shorter than asked for, which is what `techApiRequestAllItems` watches for.
 *
 * GetCourse quietly caps a page at 1000 rows, and pages that large can time out
 * or have the connection dropped, since one offer carries its products and params.
 * 250 rows a page costs little more time per row than 500 and keeps a retried
 * page small. `get-offers` is ordered by ID upwards, so an offer created during a
 * long walk lands at the end and is read rather than shifting the pages under it.
 */
async function getOfferList(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
	const limit = this.getNodeParameter('limit', itemIndex, 50) as number;
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const fields = operation === 'getMany' ? fieldList(options.fields) : [];

	const rows = await techApiRequestAllItems.call(this, LIST_ENDPOINTS[operation], {}, {
		pageSize: 250,
		offset: offsetValue.call(this, options.offset, itemIndex),
		...(returnAll ? {} : { limit: Math.max(1, limit) }),
		...(fields.length === 0 ? {} : { mapRow: (row: IDataObject) => pick(row, fields) }),
	});

	return rows.map((row) => ({ json: row }));
}

/** `ID, title ,,price` → `['ID', 'title', 'price']`. */
function fieldList(raw: unknown): string[] {
	return String(raw ?? '')
		.split(',')
		.map((name) => name.trim())
		.filter((name) => name !== '');
}

/**
 * The named keys of a row, in the order they were named and spelt as the API
 * spells them. Matching ignores case — n8n's linter will not let the placeholder
 * say `id` in lower case, so `ID` has to work. A key the row does not have is
 * left out rather than written as null: a misspelt one should look missing, not
 * empty.
 */
function pick(row: IDataObject, fields: string[]): IDataObject {
	const keys = new Map(Object.keys(row).map((key) => [key.toLowerCase(), key]));
	const out: IDataObject = {};
	for (const name of fields) {
		const key = keys.get(name.toLowerCase());
		if (key !== undefined) out[key] = row[key];
	}
	return out;
}

export async function execute(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	switch (operation) {
		case 'get':
			return await getOffer.call(this, itemIndex);
		case 'getMany':
		case 'getManyTags':
			return await getOfferList.call(this, operation, itemIndex);
		default:
			throw unknownOperation.call(this, 'offer', operation, itemIndex);
	}
}
