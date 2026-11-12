import type { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { offsetOption, returnAllProperties } from '../../descriptions/common';
import { offsetValue, toItems } from '../../helpers/request';
import { toGetCourseDateTime } from '../../../../../utils/dates';
import { unknownOperation } from '../../../../../utils/router';
import { compactQuery, techApiRequest, techApiRequestAllItems } from '../../transport';

const showFor = (operations: string[]): INodeProperties['displayOptions'] => ({
	show: { resource: ['call'], operation: operations },
});

/**
 * Two writes into a call record, and since 0.6.0 one read.
 *
 * GetCourse names both writes «Добавить…», but its own documentation ends
 * each of them with «Повторный вызов перезаписывает значение»: each writes one
 * single-valued field, and the second call replaces what the first one put
 * there. Appending in a loop therefore keeps only the last iteration, and
 * retrying a step is harmless only because the same text is written twice.
 *
 * `GET /call/get-calls` (in the specification since November 2026) is the read:
 * the calls of the account, newest first, with `description` and `comment`, so
 * the old value can now be read before it is replaced. Until then the only way
 * back was `GET /deal/get-calls`, which needs an order ID.
 */
export const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'addComment',
		displayOptions: { show: { resource: ['call'] } },
		options: [
			{
				name: 'Get Many',
				value: 'getMany',
				action: 'Get many calls',
				description:
					'Звонки аккаунта, от новых к старым. Each call carries its manager, result, description and the phone calls it was made of, recordings included. Options narrow it to a period of creation or to one manager.',
			},
			{
				name: 'Set Description (Overwrites)',
				value: 'addComment',
				action: 'Set the description of a call',
				description:
					"Повторный вызов перезаписывает значение — this replaces the call's «Описание» field outright and never appends to it. GetCourse calls the method «Добавить комментарий к звонку», which reads as though it added one.",
			},
			{
				name: 'Set Transcription (Overwrites)',
				value: 'addTranscription',
				action: 'Set the transcription of a call',
				description:
					"Повторный вызов перезаписывает значение — this replaces the call's «Транскрибация» field outright and never appends to it. A transcript sent in pieces therefore ends up as its last piece.",
			},
		],
	},
	{
		displayName:
			"Повторный вызов перезаписывает значение. Whatever stands in the call's «Описание» — including anything a manager typed there — is replaced by the text below; Get Many reads the old value first, in description. Do not put this operation in a loop that means to append.",
		name: 'setDescriptionNotice',
		type: 'notice',
		default: '',
		displayOptions: showFor(['addComment']),
	},
	{
		displayName:
			"Повторный вызов перезаписывает значение. The call's «Транскрибация» is replaced by the text below, so a transcript assembled from several chunks has to be joined into one value before it is sent, not sent chunk by chunk.",
		name: 'setTranscriptionNotice',
		type: 'notice',
		default: '',
		displayOptions: showFor(['addTranscription']),
	},
	{
		displayName: 'Call ID',
		name: 'callId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: showFor(['addComment', 'addTranscription']),
		description:
			'ID звонка — the ID of a row of Get Many, of Get Calls on the Order resource, or of a call event delivered to the GetCourse Trigger node, event_object_id 8. The documentation never says whether it means the activity ID or the nested phone call ID — the activity is what carries «Описание» and «Транскрибация», so that is the one to send.',
	},
	{
		displayName: 'Text',
		name: 'text',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		required: true,
		displayOptions: showFor(['addComment', 'addTranscription']),
		description:
			'Текст, который заменит содержимое поля — «Описание» or «Транскрибация», depending on the operation. A blank value is refused here rather than sent, because the field would be emptied rather than left alone.',
	},
	...returnAllProperties(showFor(['getMany'])),
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: showFor(['getMany']),
		options: [
			{
				displayName: 'Created After',
				name: 'startAt',
				type: 'dateTime',
				default: '',
				description:
					'Начало интервала создания звонков. Sent as wall-clock time in the workflow timezone, YYYY-MM-DD HH:MM:SS — GetCourse refuses an ISO date here.',
			},
			{
				displayName: 'Created Before',
				name: 'finishAt',
				type: 'dateTime',
				default: '',
				description:
					'Конец интервала создания звонков. Sent as wall-clock time in the workflow timezone, YYYY-MM-DD HH:MM:SS.',
			},
			{
				displayName: 'Manager Name or ID',
				name: 'managerUserId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getManagers' },
				default: '',
				description:
					'Только звонки этого менеджера. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			offsetOption('звонков'),
		],
	},
];

/** Which field each operation overwrites, and where. */
const TARGETS: Record<string, { endpoint: string; field: string }> = {
	addComment: { endpoint: '/call/add-comment', field: 'description' },
	addTranscription: { endpoint: '/call/add-transcription', field: 'transcription' },
};

/**
 * `GET /call/get-calls`, walked page by page.
 *
 * The list is newest first, so a call made during a long walk pushes every row
 * one place down and the next page opens with a row already read. Repeated IDs
 * are dropped rather than returned twice. GetCourse refuses a limit above 1000.
 */
async function getCalls(this: IExecuteFunctions, itemIndex: number): Promise<INodeExecutionData[]> {
	const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
	const limit = this.getNodeParameter('limit', itemIndex, 50) as number;
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const timezone = this.getTimezone();
	const manager = String(options.managerUserId ?? '').trim();

	const qs = compactQuery({
		start_at: toGetCourseDateTime(options.startAt, timezone),
		finish_at: toGetCourseDateTime(options.finishAt, timezone),
		manager_user_id: manager === '' ? undefined : Number(manager),
	});

	const rows = await techApiRequestAllItems.call(this, '/call/get-calls', qs, {
		pageSize: 500,
		offset: offsetValue.call(this, options.offset, itemIndex),
		...(returnAll ? {} : { limit: Math.max(1, limit) }),
	});

	const seen = new Set<unknown>();
	return rows
		.filter((row) => {
			if (row.id === undefined || row.id === null) return true;
			if (seen.has(row.id)) return false;
			seen.add(row.id);
			return true;
		})
		.map((row) => ({ json: row }));
}

export async function execute(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	if (operation === 'getMany') return await getCalls.call(this, itemIndex);

	const target = TARGETS[operation];
	if (target === undefined) throw unknownOperation.call(this, 'call', operation, itemIndex);

	const rawCallId = String(this.getNodeParameter('callId', itemIndex, '') ?? '').trim();

	if (rawCallId === '') {
		throw new NodeOperationError(this.getNode(), 'No call named', {
			description:
				'Give the numeric call ID — Get Calls on the Order resource is where it comes from.',
			itemIndex,
		});
	}

	const text = String(this.getNodeParameter('text', itemIndex, '') ?? '');

	// The blank is stopped here rather than passed on. Both endpoints replace the
	// whole field, so an expression that happened to resolve to '' would not be a
	// no-op — it would erase a description or a transcript, with nothing left to
	// restore it from.
	if (text.trim() === '') {
		throw new NodeOperationError(this.getNode(), 'No text to write', {
			description: `Fill in Text — an empty value would clear the call's ${target.field} instead of leaving it as it is.`,
			itemIndex,
		});
	}

	const callId = Number(rawCallId);

	const data = await techApiRequest.call(this, 'POST', target.endpoint, { callId, text });

	// The answer is `{"result": true}` and nothing else, which says nothing about
	// which call it belonged to — unusable in a run over several items. The call
	// and the field that was overwritten are put in front of it.
	return toItems(data, { result: true }).map((row) => ({
		json: { callId, field: target.field, ...row },
	}));
}
