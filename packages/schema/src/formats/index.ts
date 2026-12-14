// JSON Schema 2020-12 的格式检查函数，供 compile() 的 `formats` 选项使用。
// 这个入口可按需导入。未启用时 `format` 只作注解，打包时不会引入这些检查函数。

import type { FormatCheck } from "../types.ts";
import { IsDate } from "./typebox/date.ts";
import { IsDateTime } from "./typebox/date_time.ts";
import { IsDuration } from "./typebox/duration.ts";
import { IsEmail } from "./typebox/email.ts";
import { IsHostname } from "./typebox/hostname.ts";
import { IsIdnEmail } from "./typebox/idn_email.ts";
import { IsIdnHostname } from "./typebox/idn_hostname.ts";
import { IsIPv4 } from "./typebox/ipv4.ts";
import { IsIPv6 } from "./typebox/ipv6.ts";
import { IsIri } from "./typebox/iri.ts";
import { IsIriReference } from "./typebox/iri_reference.ts";
import { IsJsonPointer } from "./typebox/json_pointer.ts";
import { IsJsonPointerUriFragment } from "./typebox/json_pointer_uri_fragment.ts";
import { IsRegex } from "./typebox/regex.ts";
import { IsRelativeJsonPointer } from "./typebox/relative_json_pointer.ts";
import { IsTime } from "./typebox/time.ts";
import { IsUri } from "./typebox/uri.ts";
import { IsUriReference } from "./typebox/uri_reference.ts";
import { IsUriTemplate } from "./typebox/uri_template.ts";
import { IsUrl } from "./typebox/url.ts";
import { IsUuid } from "./typebox/uuid.ts";

/**
 * 按名称收录 JSON Schema 2020-12 定义的全部格式，以及 TypeBox 和 ajv-formats
 * 也支持的 `url` 与 `json-pointer-uri-fragment`。检查函数改编自 TypeBox
 * 1.3.27（MIT）。
 */
export const formats: Readonly<Record<string, FormatCheck>> = Object.freeze({
	date: IsDate,
	"date-time": IsDateTime,
	duration: IsDuration,
	email: IsEmail,
	hostname: IsHostname,
	"idn-email": IsIdnEmail,
	"idn-hostname": IsIdnHostname,
	ipv4: IsIPv4,
	ipv6: IsIPv6,
	iri: IsIri,
	"iri-reference": IsIriReference,
	"json-pointer": IsJsonPointer,
	"json-pointer-uri-fragment": IsJsonPointerUriFragment,
	regex: IsRegex,
	"relative-json-pointer": IsRelativeJsonPointer,
	time: IsTime,
	uri: IsUri,
	"uri-reference": IsUriReference,
	"uri-template": IsUriTemplate,
	url: IsUrl,
	uuid: IsUuid,
});
