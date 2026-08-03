import type { BeeRunEvent } from "@jobmatchme/bee-gate";

type DashboardItemPart =
	| { kind: "text"; text: string }
	| { kind: "status"; status: string; level?: "info" | "warning" | "error" }
	| {
			kind: "artifactRef";
			artifactId: string;
			referenceId?: string;
			messageId?: string;
			turnId?: string;
			createdAt?: string;
			available?: boolean;
			blobKey?: string;
			name?: string;
			title?: string;
			mimeType?: string;
			uri?: string;
			sizeBytes?: number;
	  }
	| { kind: "log"; text: string; stream?: "stdout" | "stderr" | "combined" }
	| { kind: "json"; value: unknown };

export interface DashboardRuntimeStatus {
	model?: { provider?: string; id?: string };
	contextTokens?: number;
	contextWindow?: number;
	reasoningLevel?: string;
	reasoningTokens?: number;
}

export interface ArtifactMeta {
	id: string;
	referenceId: string;
	messageId?: string;
	turnId?: string;
	createdAt: string;
	available: boolean;
	blobKey?: string;
	name?: string;
	title?: string;
	mimeType?: string;
	uri?: string;
	sizeBytes?: number;
}

export type DashboardEvent =
	| { type: "run.started"; sessionId: string; turnId: string; at: string }
	| { type: "run.completed"; sessionId: string; turnId: string; at: string; stopReason?: string }
	| { type: "run.failed"; sessionId: string; turnId: string; at: string; error: string }
	| { type: "runtime.updated"; sessionId: string; turnId?: string; runtime: DashboardRuntimeStatus; at: string }
	| {
			type: "message.created";
			sessionId: string;
			turnId?: string;
			messageId: string;
			role: "user" | "assistant";
			content: string;
			authorEmail?: string;
			at: string;
	  }
	| { type: "message.delta"; sessionId: string; turnId?: string; messageId: string; delta: string; at: string }
	| { type: "message.completed"; sessionId: string; turnId?: string; messageId: string; at: string }
	| { type: "artifact.created"; sessionId: string; turnId?: string; artifact: ArtifactMeta; at: string }
	| {
			type: "activity.created";
			sessionId: string;
			turnId?: string;
			level: "info" | "warning" | "error";
			text: string;
			at: string;
	  };

export interface CreateUserMessageEventInput {
	sessionId: string;
	routeId: string;
	operatorId: string;
	actorEmail?: string;
	text: string;
	turnId?: string;
}

export function createUserMessageEvent(input: CreateUserMessageEventInput): DashboardEvent {
	return {
		type: "message.created",
		sessionId: input.sessionId,
		turnId: input.turnId,
		messageId: input.turnId ? `${input.turnId}:user` : `${input.routeId}:${input.operatorId}:${Date.now()}`,
		role: "user",
		content: input.text,
		authorEmail: input.actorEmail,
		at: new Date().toISOString(),
	};
}

const GENERIC_RUN_ERROR = "Fabee konnte diesen Run nicht abschließen.";
const RELOGIN_RUN_ERROR = "Ihre Anmeldung ist abgelaufen. Bitte melden Sie sich neu an und versuchen Sie es erneut.";

export function sanitizeRunError(error: unknown): string {
	const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
	return /auth-expired|missing[-_ ]credential|credential/i.test(message) ? RELOGIN_RUN_ERROR : GENERIC_RUN_ERROR;
}

export function createErrorEvent(sessionId: string, error: unknown, turnId?: string): DashboardEvent {
	return {
		type: "run.failed",
		sessionId,
		turnId: turnId ?? "",
		at: new Date().toISOString(),
		error: sanitizeRunError(error),
	};
}

export function mapBeeEventToDashboardEvents(event: BeeRunEvent): DashboardEvent[] {
	switch (event.name) {
		case "run.started":
			return [{ type: "run.started", sessionId: event.sessionId, turnId: event.turnId ?? "", at: event.time }];
		case "run.completed":
			return [
				{
					type: "run.completed",
					sessionId: event.sessionId,
					turnId: event.turnId ?? "",
					at: event.time,
					stopReason: getStringPayloadValue(event.payload, "stopReason"),
				},
			];
		case "run.failed":
			return [
				{
					type: "run.failed",
					sessionId: event.sessionId,
					turnId: event.turnId ?? "",
					at: event.time,
					error: sanitizeRunError(getStringPayloadValue(event.payload, "error")),
				},
			];
		case "item.appended": {
			const item = getPayloadObject(event.payload, "item");
			if (!item) return [];
			const itemId = getStringObjectValue(item, "id");
			const role = getStringObjectValue(item, "role");
			const parts = getItemParts(item.parts);
			return mapPartsToDashboardEvents({
				parts,
				event,
				item,
				messageId: itemId,
				role,
				mode: "created",
			});
		}
		case "item.updated": {
			const messageId = getStringPayloadValue(event.payload, "itemId");
			const parts = getItemParts(getPayloadValue(event.payload, "appendParts"));
			return mapPartsToDashboardEvents({
				parts,
				event,
				messageId,
				role: "assistant",
				mode: "delta",
			});
		}
		case "item.completed": {
			const messageId = getStringPayloadValue(event.payload, "itemId");
			if (!messageId) return [];
			return [
				{ type: "message.completed", sessionId: event.sessionId, turnId: event.turnId, messageId, at: event.time },
			];
		}
		default:
			return [];
	}
}

function mapPartsToDashboardEvents(input: {
	parts: DashboardItemPart[];
	event: BeeRunEvent;
	item?: Record<string, unknown>;
	messageId?: string;
	role?: string;
	mode: "created" | "delta";
}): DashboardEvent[] {
	const events: DashboardEvent[] = [];
	const text = input.parts
		.filter((part): part is Extract<DashboardItemPart, { kind: "text" }> => part.kind === "text")
		.map((part) => part.text)
		.join("");

	if (text && input.messageId) {
		events.push(
			input.mode === "created"
				? {
						type: "message.created",
						sessionId: input.event.sessionId,
						turnId: input.event.turnId,
						messageId: input.messageId,
						role: input.role === "user" ? "user" : "assistant",
						content: text,
						at: input.event.time,
					}
				: {
						type: "message.delta",
						sessionId: input.event.sessionId,
						turnId: input.event.turnId,
						messageId: input.messageId,
						delta: text,
						at: input.event.time,
					},
		);
	}

	for (const artifact of getArtifactRefs(input)) {
		events.push({
			type: "artifact.created",
			sessionId: input.event.sessionId,
			turnId: artifact.turnId,
			artifact,
			at: artifact.createdAt,
		});
	}

	for (const part of input.parts) {
		if (part.kind === "status") {
			events.push({
				type: "activity.created",
				sessionId: input.event.sessionId,
				turnId: input.event.turnId,
				level: part.level ?? "info",
				text: part.status,
				at: input.event.time,
			});
		}

		if (part.kind === "log") {
			events.push({
				type: "activity.created",
				sessionId: input.event.sessionId,
				turnId: input.event.turnId,
				level: part.stream === "stderr" ? "warning" : "info",
				text: part.text,
				at: input.event.time,
			});
		}

		if (part.kind === "json") {
			const runtime = runtimeValue(part.value);
			if (runtime)
				events.push({
					type: "runtime.updated",
					sessionId: input.event.sessionId,
					turnId: input.event.turnId,
					runtime,
					at: input.event.time,
				});
		}
	}

	return events;
}

function getArtifactRefs(input: {
	parts: DashboardItemPart[];
	event: BeeRunEvent;
	item?: Record<string, unknown>;
}): ArtifactMeta[] {
	const artifacts = new Map<string, ArtifactMeta>();
	const addArtifact = (artifact: ArtifactMeta) => {
		const normalized = omitUndefined(artifact);
		const key = normalized.referenceId;
		artifacts.set(key, mergeDefined(artifacts.get(key), normalized));
	};
	const association = input.item ? getItemArtifactAssociation(input.item) : undefined;

	for (const part of input.parts) {
		if (part.kind !== "artifactRef") continue;
		addArtifact({
			id: part.artifactId,
			referenceId: part.referenceId ?? association?.referenceId ?? part.artifactId,
			messageId: part.messageId ?? association?.messageId,
			turnId: part.turnId ?? association?.turnId ?? input.event.turnId,
			createdAt: part.createdAt ?? association?.createdAt ?? input.event.time,
			available: part.available ?? association?.available ?? true,
			blobKey: part.blobKey,
			name: part.name,
			title: part.title,
			mimeType: part.mimeType,
			uri: part.uri,
			sizeBytes: part.sizeBytes,
		});
	}

	if (association?.artifactId && association.referenceId && artifacts.size === 0 && input.item) {
		const metadata = getArtifactMetadata(input.item);
		addArtifact({
			...metadata,
			id: association.artifactId,
			referenceId: association.referenceId,
			messageId: association.messageId,
			turnId: association.turnId ?? input.event.turnId,
			createdAt: association.createdAt ?? input.event.time,
			available: association.available ?? true,
		});
	}

	return [...artifacts.values()];
}

function getItemArtifactAssociation(item: Record<string, unknown>): {
	artifactId?: string;
	referenceId?: string;
	messageId?: string;
	turnId?: string;
	createdAt?: string;
	available?: boolean;
} {
	const payload = getObjectValue(item.payload);
	const reference = getObjectValue(payload?.artifactRef) ?? getObjectValue(payload?.reference);
	const messageId = getFirstString(item.references);
	return {
		artifactId: reference ? getStringObjectValue(reference, "artifactId") : undefined,
		referenceId:
			(reference ? getStringObjectValue(reference, "referenceId") : undefined) ?? getStringObjectValue(item, "id"),
		messageId: reference ? (getStringObjectValue(reference, "messageId") ?? messageId) : messageId,
		turnId: reference ? getStringObjectValue(reference, "turnId") : undefined,
		createdAt: reference
			? (getStringObjectValue(reference, "timestamp") ?? getStringObjectValue(reference, "createdAt"))
			: undefined,
		available: reference ? getBooleanObjectValue(reference, "available") : undefined,
	};
}

function getArtifactMetadata(item: Record<string, unknown>): Partial<ArtifactMeta> {
	const payload = getObjectValue(item.payload);
	const artifact = getObjectValue(payload?.artifact) ?? payload ?? item;
	return omitUndefined({
		blobKey: getStringObjectValue(artifact, "blobKey"),
		name: getStringObjectValue(artifact, "name"),
		title: getStringObjectValue(artifact, "title"),
		mimeType: getStringObjectValue(artifact, "mimeType"),
		uri: getStringObjectValue(artifact, "uri"),
		sizeBytes: getNumberObjectValue(artifact, "sizeBytes"),
	});
}

function omitUndefined<T extends object>(value: T): T {
	const result = {} as Record<string, unknown>;
	for (const [key, item] of Object.entries(value)) {
		if (item !== undefined) result[key] = item;
	}
	return result as T;
}

function mergeDefined<T extends object>(previous: T | undefined, next: T): T {
	if (!previous) return next;
	const merged = { ...previous } as Record<string, unknown>;
	for (const [key, value] of Object.entries(next)) {
		if (key === "available" && merged[key] === true && value === false) continue;
		if (value !== undefined) merged[key] = value;
	}
	return merged as T;
}

function getFirstString(value: unknown): string | undefined {
	return Array.isArray(value) && typeof value[0] === "string" ? value[0] : undefined;
}

function getPayloadObject(payload: unknown, key: string): Record<string, unknown> | undefined {
	const value = getPayloadValue(payload, key);
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function getPayloadValue(payload: unknown, key: string): unknown {
	if (!payload || typeof payload !== "object") return undefined;
	return (payload as Record<string, unknown>)[key];
}

function getStringPayloadValue(payload: unknown, key: string): string | undefined {
	if (!payload || typeof payload !== "object") return undefined;
	return getStringObjectValue(payload as Record<string, unknown>, key);
}

function getStringObjectValue(object: Record<string, unknown>, key: string): string | undefined {
	const value = object[key];
	return typeof value === "string" ? value : undefined;
}

function getItemParts(value: unknown): DashboardItemPart[] {
	if (!Array.isArray(value)) return [];
	const parts: DashboardItemPart[] = [];

	for (const rawPart of value) {
		if (!rawPart || typeof rawPart !== "object") continue;
		const part = rawPart as Record<string, unknown>;
		const kind = getStringObjectValue(part, "kind");

		if (kind === "text") {
			const text = getStringObjectValue(part, "text");
			if (text !== undefined) parts.push({ kind, text });
		}

		if (kind === "status") {
			const status = getStringObjectValue(part, "status");
			if (status !== undefined) parts.push({ kind, status, level: getLevelValue(part.level) });
		}

		if (kind === "artifactRef") {
			const artifactId = getStringObjectValue(part, "artifactId");
			if (artifactId !== undefined) {
				parts.push({
					kind,
					artifactId,
					referenceId: getStringObjectValue(part, "referenceId"),
					messageId: getStringObjectValue(part, "messageId"),
					turnId: getStringObjectValue(part, "turnId"),
					createdAt: getStringObjectValue(part, "createdAt") ?? getStringObjectValue(part, "timestamp"),
					available: getBooleanObjectValue(part, "available"),
					blobKey: getStringObjectValue(part, "blobKey"),
					name: getStringObjectValue(part, "name"),
					title: getStringObjectValue(part, "title"),
					mimeType: getStringObjectValue(part, "mimeType"),
					uri: getStringObjectValue(part, "uri"),
					sizeBytes: getNumberObjectValue(part, "sizeBytes"),
				});
			}
		}

		if (kind === "log") {
			const text = getStringObjectValue(part, "text");
			if (text !== undefined) parts.push({ kind, text, stream: getLogStreamValue(part.stream) });
		}

		if (kind === "json") parts.push({ kind, value: part.value });
	}

	return parts;
}

function getNumberObjectValue(object: Record<string, unknown>, key: string): number | undefined {
	const value = object[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function getBooleanObjectValue(object: Record<string, unknown>, key: string): boolean | undefined {
	const value = object[key];
	return typeof value === "boolean" ? value : undefined;
}

function runtimeValue(value: unknown): DashboardRuntimeStatus | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	if (record.type !== "runtime") return undefined;
	const usage = getObjectValue(record.usage);
	const modelValue = getObjectValue(record.model);
	const model = modelValue
		? { provider: getStringObjectValue(modelValue, "provider"), id: getStringObjectValue(modelValue, "id") }
		: undefined;
	const runtime = {
		model: model && (model.provider || model.id) ? model : undefined,
		contextTokens: usage && getNumberObjectValue(usage, "contextTokens"),
		contextWindow: usage && getNumberObjectValue(usage, "contextWindow"),
		reasoningLevel: getStringObjectValue(record, "thinkingLevel"),
		reasoningTokens: usage && getNumberObjectValue(usage, "reasoning"),
	};
	return Object.values(runtime).some((item) => item !== undefined) ? runtime : undefined;
}

function getObjectValue(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function getLevelValue(value: unknown): "info" | "warning" | "error" | undefined {
	return value === "info" || value === "warning" || value === "error" ? value : undefined;
}

function getLogStreamValue(value: unknown): "stdout" | "stderr" | "combined" | undefined {
	return value === "stdout" || value === "stderr" || value === "combined" ? value : undefined;
}
