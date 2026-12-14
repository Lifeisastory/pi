/** 单条服务端推送事件，含 `event` 字段、用换行符拼接的 `data` 行和诊断所需的原始行。 */
export interface ServerSentEvent {
	event: string | null;
	data: string;
	raw: string[];
}

/**
 * 从 UTF-8 字节流中解析服务端推送事件。支持 LF、CRLF 和 CR 换行，空行结束一个事件。
 * 只扫描新文本，未完成的行在结束时才读取一次，因此即使大事件分成许多片，耗时也只随大小线性增长。
 */
export class SseDecoder {
	private readonly decoder = new TextDecoder();
	/** 末尾尚未完整的一行。 */
	private pendingLine = "";
	/** 前一段以 CR 结束，若下一段以 LF 开头，则二者合为一个 CRLF。 */
	private skipLeadingLf = false;
	private event: string | null = null;
	private data: string[] = [];
	private raw: string[] = [];

	/** 接收下一批字节并返回本次收齐的事件。 */
	push(bytes: Uint8Array): ServerSentEvent[] {
		return this.decodeText(this.decoder.decode(bytes, { stream: true }));
	}

	/** 结束流并返回剩余事件，即使最后一个事件缺少结尾空行也会返回。 */
	end(): ServerSentEvent[] {
		const events = this.decodeText(this.decoder.decode());
		if (this.pendingLine) this.decodeLine(this.pendingLine);
		this.pendingLine = "";
		this.skipLeadingLf = false;
		const last = this.flush();
		if (last) events.push(last);
		return events;
	}

	private decodeText(text: string): ServerSentEvent[] {
		const events: ServerSentEvent[] = [];
		let start = this.skipLeadingLf && text.startsWith("\n") ? 1 : 0;
		if (text.length > 0) this.skipLeadingLf = false;
		for (let i = start; i < text.length; i++) {
			const char = text[i];
			if (char !== "\r" && char !== "\n") continue;
			const event = this.decodeLine(this.pendingLine + text.slice(start, i));
			if (event) events.push(event);
			this.pendingLine = "";
			if (char === "\r") {
				if (i + 1 === text.length) this.skipLeadingLf = true;
				else if (text[i + 1] === "\n") i++;
			}
			start = i + 1;
		}
		this.pendingLine += text.slice(start);
		return events;
	}

	private decodeLine(line: string): ServerSentEvent | undefined {
		if (line === "") return this.flush();
		this.raw.push(line);
		if (line.startsWith(":")) return undefined;
		const colon = line.indexOf(":");
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		if (field === "event") this.event = value;
		else if (field === "data") this.data.push(value);
		return undefined;
	}

	private flush(): ServerSentEvent | undefined {
		if (!this.event && this.data.length === 0) {
			this.event = null;
			this.raw = [];
			return undefined;
		}
		const event: ServerSentEvent = { event: this.event, data: this.data.join("\n"), raw: this.raw };
		this.event = null;
		this.data = [];
		this.raw = [];
		return event;
	}
}
