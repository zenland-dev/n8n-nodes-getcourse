import { randomInt } from 'n8n-workflow';

export interface FormFile {
	name: string;
	mimeType: string;
	data: Buffer;
}

/** A value safe inside a quoted header parameter. */
function headerValue(value: string): string {
	return value.replace(/["\r\n]/g, '_');
}

/**
 * Fields and files as multipart/form-data, every file under the same field name.
 *
 * Encoded by hand: the form-data package would be a dependency, and a community
 * node may not have any.
 */
export function formWithFiles(
	fields: Record<string, string>,
	fileField: string,
	files: FormFile[],
): { data: Buffer; contentType: string } {
	const boundary = `----n8nGetCourse${Date.now().toString(36)}${randomInt(1_000_000)}`;
	const parts: Buffer[] = [];

	for (const [name, value] of Object.entries(fields)) {
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
				'utf8',
			),
		);
	}

	for (const file of files) {
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${headerValue(file.name)}"\r\n` +
					`Content-Type: ${headerValue(file.mimeType) || 'application/octet-stream'}\r\n\r\n`,
				'utf8',
			),
			file.data,
			Buffer.from('\r\n', 'utf8'),
		);
	}

	parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

	return { data: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
