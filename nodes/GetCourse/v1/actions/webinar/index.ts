import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { offsetOption, returnAllProperties } from '../../descriptions/common';
import { offsetValue, toItems } from '../../helpers/request';
import { toGetCourseDateTime } from '../../../../../utils/dates';
import { splitList } from '../../../../../utils/query';
import { unknownOperation } from '../../../../../utils/router';
import { compactQuery, techApiRequest, techApiRequestAllItems } from '../../transport';

const showFor = (operations: string[]): INodeProperties['displayOptions'] => ({
	show: { resource: ['webinar'], operation: operations },
});

/** The two webinar types `type` takes; the answer spells them in `subtype`. */
const WEBINAR_TYPES = [
	{ name: 'Automatic Webinar', value: 'AutoWebinar' },
	{ name: 'Live Webinar', value: 'LiveWebinar' },
];

/** What Include adds to a participant, and the flag of `get-webinar-stat` that asks for it. */
const STAT_PARTS = [
	{ name: 'Clicks on Sales Blocks', value: 'clicks', flag: 'show_clicks' },
	{ name: 'Comments', value: 'comments', flag: 'show_comments' },
	{ name: 'Orders', value: 'deals', flag: 'show_deals' },
	{ name: 'Payments', value: 'payments', flag: 'show_payments' },
	{ name: 'Presence', value: 'presence', flag: 'show_presence' },
];

/** The three operations that name a single webinar to act on. */
const SINGLE = ['addComment', 'moderateComment', 'moderateUser'];

/**
 * Вебинары — the room, its chat, its audience, and the two ways to police it.
 *
 * Three reads and three writes. `get-all-webinars` took no parameters until the
 * specification of November 2026 gave it `type`, `limit` and `offset`; it is
 * also what the webinar dropdowns elsewhere in this node are built from. A bare
 * call still answered every webinar, more than the 100 the specification gives
 * as its default (12.11.2026). `get-webinar-stat` is the audience of one launch.
 *
 * A note on authentication: alone among the sixty-five endpoints, these five
 * declare no `security` block in GetCourse's own OpenAPI document. That is an
 * omission in the document rather than a public API — all five still document a
 * 403 — so they go through the same authenticated transport as everything else.
 */
export const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getMany',
		displayOptions: { show: { resource: ['webinar'] } },
		options: [
			{
				name: 'Add Comment',
				value: 'addComment',
				action: 'Add a comment to a webinar chat',
				description:
					'Опубликовать сообщение в чате вебинара от имени модератора. GetCourse answers with the new comment_id, which Moderate Comment takes.',
			},
			{
				name: 'Get Many',
				value: 'getMany',
				action: 'Get many webinars',
				description:
					'Все вебинары аккаунта, от старых к новым по ID. Return All is on by default, as the operation read everything before it could do otherwise; Options narrow the list to live or automatic webinars.',
			},
			{
				name: 'Get Many by IDs',
				value: 'getByIds',
				action: 'Get many webinars by ID',
				description:
					'Вебинары по списку ID. A read that GetCourse implemented as a POST for the sake of the array — it creates and changes nothing.',
			},
			{
				name: 'Get Stats',
				value: 'getStats',
				action: 'Get the participants of a webinar',
				description:
					'Статистика участников вебинара — one item per participant of a launch, the latest unless Options name another: name, email, phone, and with Include their presence, comments, clicks on sales blocks, orders and payments',
			},
			{
				name: 'Moderate Comment',
				value: 'moderateComment',
				action: 'Moderate a webinar chat comment',
				description:
					'Удалить сообщение или пропустить его через премодерацию. Necessarily irreversible from the workflow side: nothing in the API restores a deleted comment.',
			},
			{
				name: 'Moderate User',
				value: 'moderateUser',
				action: 'Moderate a webinar chat user',
				description:
					'Забанить участника в чате вебинара или снять бан. Изоляция держится, пока её не снимут отдельным вызовом.',
			},
		],
	},
	{
		displayName:
			'Модерация применяется сразу и со стороны воркфлоу необратима: удалённое сообщение не вернуть ничем, а «Отклонить все» снимает с премодерации не только выбранный комментарий, но и все остальные сообщения того же участника, которые её ждут. Бан тоже сам не проходит — его снимает только операция Moderate User с действием «Снять изоляцию».',
		name: 'webinarModerationNotice',
		type: 'notice',
		default: '',
		displayOptions: showFor(['moderateComment', 'moderateUser']),
	},
	// Return All is on by default for Get Many: until 0.6.0 it read every webinar, and a
	// workflow saved then stores no Return All of its own, so it keeps reading them all.
	...returnAllProperties(showFor(['getMany'])).map((property) =>
		property.name === 'returnAll' ? { ...property, default: true } : property,
	),
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: showFor(['getMany']),
		options: [
			offsetOption('вебинаров'),
			{
				displayName: 'Type',
				name: 'type',
				type: 'options',
				default: 'LiveWebinar',
				options: WEBINAR_TYPES,
				description: 'Только вебинары этого вида — subtype in the answer, while its type is hangouts for both',
			},
		],
	},
	...returnAllProperties(showFor(['getStats'])),
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: showFor(['getStats']),
		options: [
			{
				displayName: 'Include',
				name: 'include',
				type: 'multiOptions',
				default: [],
				options: STAT_PARTS.map(({ name, value }) => ({ name, value })),
				description:
					'Что добавить к каждому участнику. Each part is an empty list unless asked for, so ask only for what the workflow reads.',
			},
			{
				displayName: 'Launch Number',
				name: 'launchNumber',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 1,
				description: 'Номер запуска. Left out, GetCourse takes the latest one.',
			},
			offsetOption('участников'),
			{
				displayName: 'Type',
				name: 'type',
				type: 'options',
				default: 'LiveWebinar',
				options: WEBINAR_TYPES,
				description: 'Тип вебинара, если его нужно указать явно',
			},
			{
				displayName: 'Webinar Date From',
				name: 'minDate',
				type: 'dateTime',
				default: '',
				description:
					'Нижняя граница даты вебинара. Sent as wall-clock time in the workflow timezone, YYYY-MM-DD HH:MM:SS.',
			},
			{
				displayName: 'Webinar Date To',
				name: 'maxDate',
				type: 'dateTime',
				default: '',
				description:
					'Верхняя граница даты вебинара. Sent as wall-clock time in the workflow timezone, YYYY-MM-DD HH:MM:SS.',
			},
		],
	},
	{
		displayName: 'Webinar Name or ID',
		name: 'webinarId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getWebinars' },
		default: '',
		required: true,
		displayOptions: showFor(SINGLE),
		description:
			'Вебинар, в чате которого работаем. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Webinar Name or ID',
		name: 'webinarId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getWebinars' },
		default: '',
		required: true,
		displayOptions: showFor(['getStats']),
		description:
			'Вебинар, участники которого нужны. A webinar that has never been launched answers «Launch model is not found». Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Webinar Names or IDs',
		name: 'webinarIds',
		type: 'multiOptions',
		typeOptions: { loadOptionsMethod: 'getWebinars' },
		default: [],
		required: true,
		displayOptions: showFor(['getByIds']),
		description:
			'Вебинары, которые нужно получить, — длину списка спецификация не ограничивает. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Moderator Name or ID',
		name: 'moderatorId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getManagers' },
		default: '',
		required: true,
		displayOptions: showFor(['addComment']),
		description:
			'Автор комментария — сотрудник, от чьего имени сообщение появится в чате. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Text',
		name: 'text',
		type: 'string',
		typeOptions: { rows: 3 },
		default: '',
		required: true,
		displayOptions: showFor(['addComment']),
		description: 'Текст сообщения, каким его увидят участники вебинара',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: showFor(['addComment']),
		options: [
			{
				displayName: 'Is Private Reply',
				name: 'isPrivateReply',
				type: 'boolean',
				default: false,
				description:
					'Whether to answer the person privately (ответить лично), so the message reaches them and nobody else in the chat. Needs Reply to User ID and Reply to User Type.',
			},
			{
				displayName: 'Reply to User ID',
				name: 'replyToUserId',
				type: 'string',
				default: '',
				description:
					'ID участника, на чьё сообщение отвечаем. Required for a private reply; GetCourse sends it with the Webinar Comments event, in webinar_user.',
			},
			{
				displayName: 'Reply to User Type',
				name: 'replyToUserType',
				type: 'number',
				default: 1,
				description:
					'Тип участника, на чьё сообщение отвечаем: 1 или 2. Required for a private reply; GetCourse sends it with the Webinar Comments event, as the type of the user in webinar_user.',
			},
			{
				displayName: 'Webinar Launch Number',
				name: 'webinarLaunchNumber',
				type: 'number',
				default: 0,
				description:
					'ID запуска автовебинара — нужен автовебинарам с частыми параллельными запусками или с запуском по расписанию. Оставленный нулём, он не отправляется, и GetCourse сам возьмёт ближайший или уже идущий запуск.',
			},
		],
	},
	{
		displayName: 'Comment ID',
		name: 'commentId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: showFor(['moderateComment']),
		description:
			'ID сообщения в чате вебинара. Метода, который вернул бы комментарии, в API нет — ID приходит с вебхуком «Комментарии вебинаров», который принимает триггер этого пакета.',
	},
	{
		displayName: 'Moderation Action',
		name: 'commentAction',
		type: 'options',
		// Approval rather than deletion, because a default is what a mis-wired
		// workflow does before anybody notices, and one of these two cannot be undone.
		default: 'premoderation_accept',
		required: true,
		displayOptions: showFor(['moderateComment']),
		options: [
			{
				name: 'Accept in Premoderation (Принять)',
				value: 'premoderation_accept',
				description: 'Опубликовать сообщение, ожидающее премодерации',
			},
			{
				name: 'Delete (Удалить)',
				value: 'delete',
				description: 'Убрать сообщение из чата навсегда — восстановить его нечем',
			},
			{
				name: 'Reject All From the Author (Отклонить все)',
				value: 'premoderation_reject_all',
				description:
					'Отклонить это сообщение и заодно все остальные сообщения того же участника, ожидающие премодерации',
			},
			{
				name: 'Reject in Premoderation (Отклонить)',
				value: 'premoderation_reject',
				description: 'Отклонить только это сообщение — в чат оно не попадёт',
			},
		],
		description: 'Что сделать с сообщением',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: showFor(['moderateComment']),
		options: [
			{
				displayName: 'Moderator Name or ID',
				name: 'moderatorId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getManagers' },
				default: '',
				description:
					'От чьего имени выполняется модерация — здесь метод его принимает, но не требует, в отличие от публикации комментария. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
		],
	},
	{
		displayName: 'User ID',
		name: 'userId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: showFor(['moderateUser']),
		description: 'ID участника, которого модерируем',
	},
	{
		displayName: 'User Type',
		name: 'userType',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 1,
		required: true,
		displayOptions: showFor(['moderateUser']),
		description:
			'Тип участника, который метод требует обязательно. Смысл значений не описан нигде: поле объявлено целым числом, а единственный пример в спецификации — строка «1 или 2», так что узел шлёт число и выбор оставляет за вами.',
	},
	{
		displayName: 'Moderation Action',
		name: 'userAction',
		type: 'options',
		default: 'isolation',
		required: true,
		displayOptions: showFor(['moderateUser']),
		options: [
			{
				name: 'Ban in Chat (Изоляция)',
				value: 'isolation',
				description: 'Забанить участника — писать в чат вебинара он больше не сможет',
			},
			{
				name: 'Unban in Chat (Снять изоляцию)',
				value: 'isolation_remove',
				description: 'Вернуть забаненному участнику право писать в чат',
			},
		],
		description: 'Что сделать с участником',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: showFor(['moderateUser']),
		options: [
			{
				displayName: 'Moderator Name or ID',
				name: 'moderatorId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getManagers' },
				default: '',
				description:
					'От чьего имени выполняется бан — метод его принимает, но не требует. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Webinar Launch Number',
				name: 'webinarLaunchNumber',
				type: 'number',
				default: 0,
				description:
					'ID запуска автовебинара — нужен автовебинарам с частыми параллельными запусками или с запуском по расписанию. Модерация сообщений этого параметра не принимает, хотя публикация комментария и бан участника принимают оба.',
			},
		],
	},
];

/**
 * Reads a numeric parameter the way the API needs it.
 *
 * Every ID in this group is typed as an integer, and the dropdowns hand back
 * numbers — but an expression can hand back anything, and Number('abc') would
 * reach GetCourse as null, which it reports as a validation error naming a field
 * the user never touched.
 */
function requireNumber(
	this: IExecuteFunctions,
	name: string,
	itemIndex: number,
	label: string,
): number {
	const raw = String(this.getNodeParameter(name, itemIndex, '') ?? '').trim();
	const value = Number(raw);

	if (raw === '' || !Number.isFinite(value)) {
		throw new NodeOperationError(this.getNode(), `${label} must be a numeric ID`, {
			description: 'Pick the value from the list, or give the number GetCourse uses for it.',
			itemIndex,
		});
	}

	return value;
}

/** A collection field the user may have added and then left at its empty default. */
function optionalNumber(value: unknown): number | undefined {
	const parsed = Number(String(value ?? '').trim());

	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Both reads answer with an array of webinars; an account with none answers with an empty one. */
function webinarItems(data: unknown): INodeExecutionData[] {
	const rows = Array.isArray(data) ? (data as IDataObject[]) : toItems(data, {});

	return rows.map((row) => ({ json: row }));
}

/**
 * `GET /webinar/get-all-webinars`, walked by `limit` and `offset`.
 *
 * Ordered by ID upwards, so a webinar created during the walk lands at the end.
 * The specification's maximum is 1000 (1001 is not refused, unlike on calls),
 * so pages are 1000.
 */
async function getWebinars(this: IExecuteFunctions, itemIndex: number): Promise<INodeExecutionData[]> {
	const returnAll = this.getNodeParameter('returnAll', itemIndex, true) as boolean;
	const limit = this.getNodeParameter('limit', itemIndex, 50) as number;
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;

	const rows = await techApiRequestAllItems.call(
		this,
		'/webinar/get-all-webinars',
		compactQuery({ type: options.type }),
		{
			pageSize: 1000,
			offset: offsetValue.call(this, options.offset, itemIndex),
			...(returnAll ? {} : { limit: Math.max(1, limit) }),
		},
	);

	return rows.map((row) => ({ json: row }));
}

/**
 * `GET /webinar/get-webinar-stat` — the participants of one launch, one item each.
 *
 * The answer is `{webinarId, launchNumber, users}` and the paging runs over
 * `users`. Left without a launch number GetCourse takes the latest launch, so
 * the first page's number is pinned for the rest of the walk: a launch that
 * starts in the middle of it must not mix two audiences into one list.
 */
async function getWebinarStats(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const webinarId = requireNumber.call(this, 'webinarId', itemIndex, 'Webinar');
	const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
	const limit = Math.max(1, this.getNodeParameter('limit', itemIndex, 50) as number);
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const timezone = this.getTimezone();
	const include = new Set(Array.isArray(options.include) ? options.include.map(String) : []);

	const qs = compactQuery({
		webinarId,
		type: options.type,
		launchNumber: optionalNumber(options.launchNumber),
		minDate: toGetCourseDateTime(options.minDate, timezone),
		maxDate: toGetCourseDateTime(options.maxDate, timezone),
	});
	for (const part of STAT_PARTS) if (include.has(part.value)) qs[part.flag] = true;

	const pageSize = 1000;
	let offset = offsetValue.call(this, options.offset, itemIndex);
	let previousHead: string | undefined;
	const out: INodeExecutionData[] = [];

	for (let page = 0; page < 10_000; page++) {
		const wanted = returnAll ? pageSize : Math.min(pageSize, limit - out.length);
		if (wanted <= 0) break;

		const data = await techApiRequest.call(this, 'GET', '/webinar/get-webinar-stat', undefined, {
			...qs,
			limit: wanted,
			offset,
		});
		const answer = (data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {}) as IDataObject;
		const users = Array.isArray(answer.users) ? (answer.users as IDataObject[]) : [];
		if (users.length === 0) break;

		const head = JSON.stringify(users[0]);
		if (head === previousHead) {
			throw new NodeOperationError(this.getNode(), 'GetCourse answered the same page twice', {
				description: `get-webinar-stat returned the same first participant at offset ${offset} as before, so it is not moving through the list.`,
				itemIndex,
			});
		}
		previousHead = head;

		if (qs.launchNumber === undefined && answer.launchNumber !== undefined) qs.launchNumber = answer.launchNumber;

		for (const user of users) {
			out.push({ json: { webinarId: answer.webinarId ?? webinarId, launchNumber: answer.launchNumber, ...user } });
		}

		if (users.length < wanted) break;
		offset += users.length;
	}

	return out;
}

/** `POST /webinar/get-webinars-by-ids` — a read, in spite of the method. */
async function getWebinarsByIds(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const selected = this.getNodeParameter('webinarIds', itemIndex, []) as unknown;

	// The picker hands back an array; an expression more often hands back the
	// comma-separated string an earlier node produced.
	const ids = (Array.isArray(selected) ? selected.map(String) : splitList(selected))
		.map((value) => Number(String(value).trim()))
		.filter((value) => Number.isFinite(value));

	if (ids.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No webinars named', {
			description: 'Pick at least one webinar, or give a comma-separated list of numeric IDs.',
			itemIndex,
		});
	}

	return webinarItems(
		await techApiRequest.call(this, 'POST', '/webinar/get-webinars-by-ids', { ids }),
	);
}

async function addComment(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const webinarId = requireNumber.call(this, 'webinarId', itemIndex, 'Webinar');
	const moderatorId = requireNumber.call(this, 'moderatorId', itemIndex, 'Moderator');
	const text = String(this.getNodeParameter('text', itemIndex, '') ?? '').trim();

	if (text === '') {
		throw new NodeOperationError(this.getNode(), 'The comment has no text', {
			description: 'GetCourse takes an empty message without complaint and shows nothing for it.',
			itemIndex,
		});
	}

	const fields = this.getNodeParameter('additionalFields', itemIndex, {}) as IDataObject;
	const body: IDataObject = { webinarId, moderatorId, text };

	const replyToUserId = optionalNumber(fields.replyToUserId);
	if (replyToUserId !== undefined) body.replyToUserId = replyToUserId;

	const replyToUserType = optionalNumber(fields.replyToUserType);
	if (replyToUserType !== undefined) body.replyToUserType = replyToUserType;

	if (fields.isPrivateReply === true) {
		// The specification of 12.10.2026 makes both mandatory for a private message.
		if (replyToUserId === undefined || replyToUserType === undefined) {
			throw new NodeOperationError(
				this.getNode(),
				'A private reply needs Reply to User ID and Reply to User Type',
				{
					description:
						'GetCourse sends a private message only to a participant named by both. The Webinar Comments ' +
						'event of the GetCourse Trigger carries them, in webinar_user.',
					itemIndex,
				},
			);
		}
		body.isPrivateReply = true;
	}

	const launch = optionalNumber(fields.webinarLaunchNumber);
	if (launch !== undefined) body.webinarLaunchNumber = launch;

	const data = await techApiRequest.call(this, 'POST', '/webinar/add-comment', body);
	const sent = { success: true, webinar_id: webinarId, moderator_id: moderatorId };

	// Since 12.10.2026 the specification answers `data: {comment_id, result}`; until then
	// it documented the bare envelope. Any other shape is passed through as before.
	if (data === null || typeof data !== 'object' || Array.isArray(data)) {
		return toItems(data, sent).map((row) => ({ json: row }));
	}

	const answer = data as IDataObject;
	if (answer.result === false) {
		throw new NodeOperationError(this.getNode(), 'GetCourse did not add the comment', {
			description: 'GetCourse accepted the request but answered result: false, without a reason.',
			itemIndex,
		});
	}

	return [{ json: { ...sent, ...answer } }];
}

async function moderateComment(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const webinarId = requireNumber.call(this, 'webinarId', itemIndex, 'Webinar');
	const commentId = requireNumber.call(this, 'commentId', itemIndex, 'Comment');
	const action = this.getNodeParameter('commentAction', itemIndex, 'delete') as string;

	const fields = this.getNodeParameter('additionalFields', itemIndex, {}) as IDataObject;
	const body: IDataObject = { webinarId, commentId, action };

	const moderatorId = optionalNumber(fields.moderatorId);
	if (moderatorId !== undefined) body.moderatorId = moderatorId;

	const data = await techApiRequest.call(this, 'POST', '/webinar/moderation-comment', body);

	// The spec says this answers with an array of webinars, which is a copy-paste
	// from the two read endpoints: moderating one comment cannot produce a list of
	// rooms. Whatever does arrive is passed through, and the likely empty answer is
	// reported as the action that was taken.
	return toItems(data, {
		success: true,
		webinar_id: webinarId,
		comment_id: commentId,
		action,
	}).map((row) => ({ json: row }));
}

async function moderateUser(
	this: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const webinarId = requireNumber.call(this, 'webinarId', itemIndex, 'Webinar');
	const userId = requireNumber.call(this, 'userId', itemIndex, 'User');
	const userType = requireNumber.call(this, 'userType', itemIndex, 'User type');
	const action = this.getNodeParameter('userAction', itemIndex, 'isolation') as string;

	const fields = this.getNodeParameter('additionalFields', itemIndex, {}) as IDataObject;
	const body: IDataObject = { webinarId, userId, userType, action };

	const moderatorId = optionalNumber(fields.moderatorId);
	if (moderatorId !== undefined) body.moderatorId = moderatorId;

	const launch = optionalNumber(fields.webinarLaunchNumber);
	if (launch !== undefined) body.webinarLaunchNumber = launch;

	const data = await techApiRequest.call(this, 'POST', '/webinar/moderation-user', body);

	// No data member here either, so the ban is reported by what it was asked to do.
	return toItems(data, { success: true, webinar_id: webinarId, user_id: userId, action }).map(
		(row) => ({ json: row }),
	);
}

export async function execute(
	this: IExecuteFunctions,
	operation: string,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	switch (operation) {
		case 'getMany':
			return await getWebinars.call(this, itemIndex);
		case 'getStats':
			return await getWebinarStats.call(this, itemIndex);
		case 'getByIds':
			return await getWebinarsByIds.call(this, itemIndex);
		case 'addComment':
			return await addComment.call(this, itemIndex);
		case 'moderateComment':
			return await moderateComment.call(this, itemIndex);
		case 'moderateUser':
			return await moderateUser.call(this, itemIndex);
		default:
			throw unknownOperation.call(this, 'webinar', operation, itemIndex);
	}
}
