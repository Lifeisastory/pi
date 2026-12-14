// 运行官方 JSON-Schema-Test-Suite 的草案 2020-12 和 7 的所有测试，包括可选和格式测试。
// KNOWN_FAILURES 中的用例必须失败，一旦通过就要从列表中移除。

import { describe, expect, it } from "vitest";
import { formats } from "../src/formats/index.ts";
import { compile } from "../src/index.ts";
import { suiteFiles, suiteSchemas } from "./suite.ts";

const KNOWN_FAILURES = new Set([
	// 不支持通过自定义元模式禁用词汇表。
	"draft2020-12/vocabulary > schema that uses custom metaschema with with no validation vocabulary > no validation: invalid number, but it still validates",
	"draft2020-12/optional/format-assertion > schema that uses custom metaschema with format-assertion: false > format-assertion: false: invalid string",
	"draft2020-12/optional/format-assertion > schema that uses custom metaschema with format-assertion: true > format-assertion: true: invalid string",
	// 通过 $ref 引用其他草案的文档时，仍按当前编译选择的草案求值。
	"draft2020-12/optional/cross-draft > refs to historic drafts are processed as historic drafts > first item not a string is valid",
	"draft7/optional/cross-draft > refs to future drafts are processed as future drafts > missing bar is invalid",
	// contentMediaType 和 contentEncoding 只作注解。
	"draft7/optional/content > validation of string-encoded content based on media type > an invalid JSON document",
	"draft7/optional/content > validation of binary string-encoding > an invalid base64 string (% is not a valid character)",
	"draft7/optional/content > validation of binary-encoded media type documents > a validly-encoded invalid JSON document",
	"draft7/optional/content > validation of binary-encoded media type documents > an invalid base64 string that is valid JSON",
]);

const schemas = suiteSchemas();

for (const file of suiteFiles()) {
	// 仅格式测试断言格式。按草案 2020-12 的规定，其他场景中 `format` 仅作注解。
	const options = {
		draft: file.draft,
		schemas,
		formats: file.name.includes("/optional/format/") ? formats : undefined,
	};
	describe(file.name, () => {
		for (const group of file.groups) {
			describe(group.description, () => {
				for (const test of group.tests) {
					const known = KNOWN_FAILURES.has(`${file.name} > ${group.description} > ${test.description}`);
					(known ? it.fails : it)(test.description, () => {
						const validator = compile(group.schema, options);
						expect(validator.check(test.data)).toBe(test.valid);
					});
					it(`${test.description} (errors agree with check)`, () => {
						const validator = compile(group.schema, options);
						const errors = validator.errors(test.data);
						expect(errors.length === 0).toBe(validator.check(test.data));
					});
				}
			});
		}
	});
}
