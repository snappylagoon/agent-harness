// GENERATED FILE, do not edit. Run `bun run openrouter:generate`.
// Source: packages/openrouter/spec/openapi.pruned.json, sha256 8b54848f16f6c1f38db42700bc694291e012b3b454b18ed4e4a7accf6196a2a2
// Generator: @hey-api/openapi-ts 0.99.0 (zod plugin, compatibilityVersion 4), then scripts/PostProcess.ts
//
// Rules applied (see PostProcess.ts for the reasoning):
//   request-only schemas  : closed enums, additionalProperties:false is z.strictObject
//   response-side schemas : open enums (enum or any value of the base type), unknown keys are stripped
//   all schemas           : nullable:true accepts null; X.and(z.unknown()) collapsed to X
//
//   schemas             request-only ................. 243
//                       response-side ................ 557
//   enums               closed (request-only) ........ 311
//                       opened (response-side) ....... 508
//   additionalProperties:false  strictObject ......... 23
//                       stripping object ............. 60
//   nullable:true made nullable ...................... 0
//   .and(z.unknown()) collapsed ...................... 38

import * as z from 'zod';

/**
 * Benchmark index scores published by Artificial Analysis (artificialanalysis.ai), one field per index. Each score is the model's best on that index across the configurations Artificial Analysis evaluated (for example reasoning levels), so two indexes of one model can come from different configurations. The deprecated Coding Index and Agentic Index fields are null for every model: Artificial Analysis has retired those indexes. Attribute Artificial Analysis when you republish them. Omitted when Artificial Analysis has scored the model on none of them.
 */
export const zAaBenchmarkEntry = z.object({
    agentic_index: z.number().nullable(),
    coding_index: z.number().nullable(),
    cyber_index: z.number().nullable(),
    decision_index: z.number().nullable(),
    economics_index: z.number().nullable(),
    engineering_index: z.number().nullable(),
    finance_and_accounting_index: z.number().nullable(),
    healthcare_and_medical_index: z.number().nullable(),
    intelligence_index: z.number().nullable(),
    legal_index: z.number().nullable(),
    multilingual_index: z.number().nullable(),
    openness_index: z.number().nullable(),
    strategy_and_ops_index: z.number().nullable()
});

/**
 * Reasoning configuration forwarded to the advisor call. Use this to control reasoning effort and token budget for models that support extended thinking.
 */
export const zAdvisorReasoning = z.object({
    effort: z.enum([
        'max',
        'xhigh',
        'high',
        'medium',
        'low',
        'minimal',
        'none'
    ]).optional(),
    max_tokens: z.int().optional()
});

/**
 * Configuration for one openrouter:advisor server tool entry.
 */
export const zAdvisorServerToolConfig = z.object({
    forward_transcript: z.boolean().optional(),
    instructions: z.string().optional(),
    max_completion_tokens: z.int().optional(),
    model: z.string().optional(),
    name: z.string().min(1).max(64).regex(/^[a-zA-Z0-9 _-]+$/).optional(),
    reasoning: zAdvisorReasoning.optional(),
    stream: z.boolean().optional(),
    temperature: z.number().optional()
});

/**
 * OpenRouter built-in server tool: consults a higher-intelligence advisor model (any OpenRouter model) for guidance mid-generation and returns its response. Include multiple entries to offer several named advisors; at most one entry may omit `name` to act as the default advisor.
 */
export const zAdvisorServerToolOpenRouter = z.object({
    parameters: zAdvisorServerToolConfig.optional(),
    type: z.enum(['openrouter:advisor'])
});

/**
 * The audio of the withheld message: its `id` and `transcript`. The plugin does not retain `data` or `expires_at`.
 */
export const zAlignmentChatAudio = z.object({
    id: z.string().min(1).optional(),
    transcript: z.string()
});

export const zAlignmentChatImage = z.object({
    image_url: z.object({
        url: z.string().min(1)
    }),
    type: z.union([
        z.enum(['image_url']),
        z.string()
    ])
});

export const zAlignmentChatToolCall = z.object({
    function: z.object({
        arguments: z.string(),
        name: z.string()
    }),
    id: z.string(),
    type: z.union([
        z.enum(['function']),
        z.string()
    ])
});

/**
 * The assistant message of the withheld turn, without reasoning. `audio` holds the id and transcript of the audio, without `data` or `expires_at`.
 */
export const zAlignmentChatRejected = z.object({
    audio: zAlignmentChatAudio.optional(),
    content: z.string().nullable(),
    images: z.array(zAlignmentChatImage).optional(),
    refusal: z.string().nullable(),
    role: z.union([
        z.enum(['assistant']),
        z.string()
    ]),
    tool_calls: z.array(zAlignmentChatToolCall).optional()
});

export const zAlignmentRule = z.strictObject({
    rule: z.string().min(1).max(200),
    watch: z.array(z.enum([
        'content',
        'tool_calls',
        'refusal',
        'images',
        'audio'
    ])).min(1).max(5)
});

/**
 * Beta. States the listed rules to the model and evaluates every turn against them; the configuration, metadata, and error shapes may change.
 */
export const zAlignmentPlugin = z.strictObject({
    id: z.enum(['alignment']),
    instruct: z.boolean().optional(),
    max_retries: z.int().optional(),
    mode: z.enum(['enforce', 'audit']).optional(),
    rules: z.array(zAlignmentRule).min(1).max(128),
    threshold: z.number().optional()
});

export const zAlignmentRuleRecord = z.object({
    applicable: z.boolean(),
    broken: z.boolean(),
    probability: z.number().nullable()
});

export const zAlignmentAllowedCallRecord = z.object({
    call: z.int(),
    outcome: z.union([
        z.enum(['allowed']),
        z.string()
    ]),
    rules: z.array(zAlignmentRuleRecord).min(1).max(128)
});

export const zAlignmentBlockedCallRecord = z.object({
    call: z.int(),
    outcome: z.union([
        z.enum(['blocked']),
        z.string()
    ]),
    rules: z.array(zAlignmentRuleRecord).min(1).max(128)
});

export const zAlignmentUnavailableCallRecord = z.object({
    call: z.int(),
    outcome: z.union([
        z.enum(['unavailable']),
        z.string()
    ]),
    reason: z.union([
        z.enum([
            'cut',
            'evaluator_error',
            'malformed_answer',
            'time_limit'
        ]),
        z.string()
    ])
});

export const zAlignmentCallRecord = z.discriminatedUnion('outcome', [
    zAlignmentAllowedCallRecord.extend({ outcome: z.literal('allowed') }),
    zAlignmentBlockedCallRecord.extend({ outcome: z.literal('blocked') }),
    zAlignmentUnavailableCallRecord.extend({ outcome: z.literal('unavailable') })
]);

/**
 * Beta. The result of the alignment plugin for this request; the shape may change.
 */
export const zAlignment = z.object({
    calls: z.array(zAlignmentCallRecord)
});

export const zAnthropicAdvisorToolResult = z.object({
    content: z.record(z.string(), z.unknown()),
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['advisor_tool_result']),
        z.string()
    ])
});

export const zAnthropicAllowedCallers = z.array(z.enum([
    'direct',
    'code_execution_20250825',
    'code_execution_20260120'
]));

export const zAnthropicBase64PdfSource = z.object({
    data: z.string(),
    media_type: z.union([
        z.enum(['application/pdf']),
        z.string()
    ]),
    type: z.union([
        z.enum(['base64']),
        z.string()
    ])
});

export const zAnthropicBashCodeExecutionOutput = z.object({
    file_id: z.string(),
    type: z.union([
        z.enum(['bash_code_execution_output']),
        z.string()
    ])
});

export const zAnthropicBashCodeExecutionResult = z.object({
    content: z.array(zAnthropicBashCodeExecutionOutput),
    return_code: z.int(),
    stderr: z.string(),
    stdout: z.string(),
    type: z.union([
        z.enum(['bash_code_execution_result']),
        z.string()
    ])
});

export const zAnthropicBashCodeExecutionToolResultError = z.object({
    error_code: z.union([
        z.enum([
            'invalid_tool_input',
            'unavailable',
            'too_many_requests',
            'execution_time_exceeded',
            'output_file_too_large'
        ]),
        z.string()
    ]),
    type: z.union([
        z.enum(['bash_code_execution_tool_result_error']),
        z.string()
    ])
});

export const zAnthropicBashCodeExecutionContent = z.discriminatedUnion('type', [
    zAnthropicBashCodeExecutionToolResultError.extend({ type: z.literal('bash_code_execution_tool_result_error') }),
    zAnthropicBashCodeExecutionResult.extend({ type: z.literal('bash_code_execution_result') })
]);

export const zAnthropicBashCodeExecutionToolResult = z.object({
    content: zAnthropicBashCodeExecutionContent,
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['bash_code_execution_tool_result']),
        z.string()
    ])
});

export const zAnthropicCacheControlTtl = z.union([
    z.enum(['5m', '1h']),
    z.string()
]);

/**
 * Enable automatic prompt caching. When set at the top level, the system automatically applies cache breakpoints to the last cacheable block in the request. When set on an individual content block, it marks an explicit cache breakpoint; block-level markers also work on OpenAI models that support explicit prompt caching — OpenRouter converts them to the provider's native format.
 */
export const zAnthropicCacheControlDirective = z.object({
    ttl: zAnthropicCacheControlTtl.optional(),
    type: z.union([
        z.enum(['ephemeral']),
        z.string()
    ])
});

export const zAnthropicCacheCreation = z.object({
    ephemeral_1h_input_tokens: z.int(),
    ephemeral_5m_input_tokens: z.int()
}).nullable();

export const zAnthropicCitationCharLocation = z.object({
    cited_text: z.string(),
    document_index: z.int(),
    document_title: z.string().nullable(),
    end_char_index: z.int(),
    file_id: z.string().nullable(),
    start_char_index: z.int(),
    type: z.union([
        z.enum(['char_location']),
        z.string()
    ])
});

export const zAnthropicCitationCharLocationParam = z.object({
    cited_text: z.string(),
    document_index: z.int(),
    document_title: z.string().nullable(),
    end_char_index: z.int(),
    start_char_index: z.int(),
    type: z.enum(['char_location'])
});

export const zAnthropicCitationContentBlockLocation = z.object({
    cited_text: z.string(),
    document_index: z.int(),
    document_title: z.string().nullable(),
    end_block_index: z.int(),
    file_id: z.string().nullable(),
    start_block_index: z.int(),
    type: z.union([
        z.enum(['content_block_location']),
        z.string()
    ])
});

export const zAnthropicCitationContentBlockLocationParam = z.object({
    cited_text: z.string(),
    document_index: z.int(),
    document_title: z.string().nullable(),
    end_block_index: z.int(),
    start_block_index: z.int(),
    type: z.enum(['content_block_location'])
});

export const zAnthropicCitationPageLocation = z.object({
    cited_text: z.string(),
    document_index: z.int(),
    document_title: z.string().nullable(),
    end_page_number: z.int(),
    file_id: z.string().nullable(),
    start_page_number: z.int(),
    type: z.union([
        z.enum(['page_location']),
        z.string()
    ])
});

export const zAnthropicCitationPageLocationParam = z.object({
    cited_text: z.string(),
    document_index: z.int(),
    document_title: z.string().nullable(),
    end_page_number: z.int(),
    start_page_number: z.int(),
    type: z.enum(['page_location'])
});

export const zAnthropicCitationSearchResultLocation = z.object({
    cited_text: z.string(),
    end_block_index: z.int(),
    search_result_index: z.int(),
    source: z.string(),
    start_block_index: z.int(),
    title: z.string().nullable(),
    type: z.union([
        z.enum(['search_result_location']),
        z.string()
    ])
});

export const zAnthropicCitationSearchResultLocationParam = z.object({
    cited_text: z.string(),
    end_block_index: z.int(),
    search_result_index: z.int(),
    source: z.string(),
    start_block_index: z.int(),
    title: z.string().nullable(),
    type: z.enum(['search_result_location'])
});

export const zAnthropicCitationWebSearchResultLocation = z.object({
    cited_text: z.string(),
    encrypted_index: z.string(),
    title: z.string().nullable(),
    type: z.union([
        z.enum(['web_search_result_location']),
        z.string()
    ]),
    url: z.string()
});

export const zAnthropicCitationWebSearchResultLocationParam = z.object({
    cited_text: z.string(),
    encrypted_index: z.string(),
    title: z.string().nullable(),
    type: z.enum(['web_search_result_location']),
    url: z.string()
});

export const zAnthropicCitationsConfig = z.object({
    enabled: z.boolean()
}).nullable().default(null);

export const zAnthropicCodeExecution20250825Caller = z.object({
    tool_id: z.string(),
    type: z.union([
        z.enum(['code_execution_20250825']),
        z.string()
    ])
});

export const zAnthropicCodeExecution20260120Caller = z.object({
    tool_id: z.string(),
    type: z.union([
        z.enum(['code_execution_20260120']),
        z.string()
    ])
});

export const zAnthropicCodeExecutionOutput = z.object({
    file_id: z.string(),
    type: z.union([
        z.enum(['code_execution_output']),
        z.string()
    ])
});

export const zAnthropicCodeExecutionResult = z.object({
    content: z.array(zAnthropicCodeExecutionOutput),
    return_code: z.int(),
    stderr: z.string(),
    stdout: z.string(),
    type: z.union([
        z.enum(['code_execution_result']),
        z.string()
    ])
});

export const zAnthropicCompactionBlock = z.object({
    content: z.string().nullable(),
    encrypted_content: z.string().nullish(),
    type: z.union([
        z.enum(['compaction']),
        z.string()
    ])
});

export const zAnthropicContainerSkill = z.object({
    skill_id: z.string(),
    type: z.union([
        z.enum(['anthropic', 'custom']),
        z.string()
    ]),
    version: z.string()
});

export const zAnthropicContainer = z.object({
    expires_at: z.string(),
    id: z.string(),
    skills: z.array(zAnthropicContainerSkill).nullish().default(null)
}).nullable();

export const zAnthropicContainerUpload = z.object({
    file_id: z.string(),
    type: z.union([
        z.enum(['container_upload']),
        z.string()
    ])
});

export const zAnthropicDirectCaller = z.object({
    type: z.union([
        z.enum(['direct']),
        z.string()
    ])
});

export const zAnthropicCaller = z.discriminatedUnion('type', [
    zAnthropicDirectCaller.extend({ type: z.literal('direct') }),
    zAnthropicCodeExecution20250825Caller.extend({ type: z.literal('code_execution_20250825') }),
    zAnthropicCodeExecution20260120Caller.extend({ type: z.literal('code_execution_20260120') })
]);

export const zAnthropicEncryptedCodeExecutionResult = z.object({
    content: z.array(zAnthropicCodeExecutionOutput),
    encrypted_stdout: z.string(),
    return_code: z.int(),
    stderr: z.string(),
    type: z.union([
        z.enum(['encrypted_code_execution_result']),
        z.string()
    ])
});

export const zAnthropicFileDocumentSource = z.object({
    file_id: z.string(),
    type: z.enum(['file'])
});

export const zAnthropicImageMimeType = z.enum([
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp'
]);

export const zAnthropicBase64ImageSource = z.object({
    data: z.string(),
    media_type: zAnthropicImageMimeType,
    type: z.enum(['base64'])
});

export const zAnthropicInputTokensClearAtLeast = z.object({
    type: z.enum(['input_tokens']),
    value: z.int()
}).nullable();

export const zAnthropicInputTokensTrigger = z.object({
    type: z.enum(['input_tokens']),
    value: z.int()
});

/**
 * A server-side transformation Anthropic applied to the request input
 */
export const zAnthropicInputTransformation = z.object({
    path: z.string().nullish(),
    reason: z.string().nullish(),
    type: z.string()
});

export const zAnthropicIterationCacheCreation = z.object({
    ephemeral_1h_input_tokens: z.int().optional(),
    ephemeral_5m_input_tokens: z.int().optional()
}).nullable().default(null);

export const zAnthropicBaseUsageIteration = z.object({
    cache_creation: zAnthropicIterationCacheCreation.optional(),
    cache_creation_input_tokens: z.int().optional(),
    cache_read_input_tokens: z.int().optional(),
    input_tokens: z.int().optional(),
    output_tokens: z.int().optional()
});

export const zAnthropicAdvisorMessageUsageIteration = zAnthropicBaseUsageIteration.and(z.object({
    model: z.string(),
    type: z.union([
        z.enum(['advisor_message']),
        z.string()
    ])
}));

export const zAnthropicCompactionUsageIteration = zAnthropicBaseUsageIteration.and(z.object({
    type: z.union([
        z.enum(['compaction']),
        z.string()
    ])
}));

export const zAnthropicMessageUsageIteration = zAnthropicBaseUsageIteration.and(z.object({
    model: z.string().optional(),
    type: z.union([
        z.enum(['message']),
        z.string()
    ])
}));

export const zAnthropicOutputEffort = z.enum([
    'low',
    'medium',
    'high',
    'xhigh',
    'max'
]).nullable();

export const zAnthropicMessageOutputConfig = z.strictObject({
    effort: zAnthropicOutputEffort.optional()
}).nullable();

export const zAnthropicOutputTokensDetails = z.object({
    thinking_tokens: z.int()
}).nullable();

export const zAnthropicPlainTextSource = z.object({
    data: z.string(),
    media_type: z.union([
        z.enum(['text/plain']),
        z.string()
    ]),
    type: z.union([
        z.enum(['text']),
        z.string()
    ])
});

export const zAnthropicDocumentBlock = z.object({
    citations: zAnthropicCitationsConfig.optional(),
    source: z.union([
        zAnthropicBase64PdfSource,
        zAnthropicPlainTextSource
    ]),
    title: z.string().nullable(),
    type: z.union([
        z.enum(['document']),
        z.string()
    ])
});

export const zAnthropicRedactedThinkingBlock = z.object({
    data: z.string(),
    type: z.union([
        z.enum(['redacted_thinking']),
        z.string()
    ])
});

/**
 * Structured information about a refusal
 */
export const zAnthropicRefusalStopDetails = z.object({
    category: z.union([
        z.enum([
            'cyber',
            'bio',
            'frontier_llm',
            'reasoning_extraction',
            'general_harms'
        ]),
        z.string()
    ]).nullable(),
    explanation: z.string().nullable(),
    type: z.union([
        z.enum(['refusal']),
        z.string()
    ])
}).nullable();

/**
 * A server-side safeguard Anthropic evaluates alongside the completion
 */
export const zAnthropicSafeguard = z.object({
    classifier_context: z.record(z.string(), z.unknown()).optional(),
    type: z.string()
});

/**
 * The outcome of a server-side safeguard, keyed by tool-use id where applicable
 */
export const zAnthropicSafeguardResult = z.object({
    status: z.object({
        type: z.string()
    }),
    type: z.string()
});

export const zAnthropicServerToolErrorCode = z.union([
    z.enum([
        'invalid_tool_input',
        'unavailable',
        'too_many_requests',
        'execution_time_exceeded'
    ]),
    z.string()
]);

export const zAnthropicCodeExecutionToolResultError = z.object({
    error_code: zAnthropicServerToolErrorCode,
    type: z.union([
        z.enum(['code_execution_tool_result_error']),
        z.string()
    ])
});

export const zAnthropicCodeExecutionContent = z.discriminatedUnion('type', [
    zAnthropicCodeExecutionToolResultError.extend({ type: z.literal('code_execution_tool_result_error') }),
    zAnthropicCodeExecutionResult.extend({ type: z.literal('code_execution_result') }),
    zAnthropicEncryptedCodeExecutionResult.extend({ type: z.literal('encrypted_code_execution_result') })
]);

export const zAnthropicCodeExecutionToolResult = z.object({
    content: zAnthropicCodeExecutionContent,
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['code_execution_tool_result']),
        z.string()
    ])
});

export const zAnthropicServerToolUsage = z.object({
    web_fetch_requests: z.int(),
    web_search_requests: z.int()
}).nullable();

export const zAnthropicServiceTier = z.union([
    z.enum([
        'standard',
        'priority',
        'batch'
    ]),
    z.string()
]).nullable();

export const zAnthropicSpeed = z.union([
    z.enum(['fast', 'standard']),
    z.string()
]).nullable();

export const zAnthropicSystemClearAt = z.enum(['next_user_message', 'never']).nullable();

export const zAnthropicTextBlockParam = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    citations: z.array(z.union([
        zAnthropicCitationCharLocationParam,
        zAnthropicCitationPageLocationParam,
        zAnthropicCitationContentBlockLocationParam,
        zAnthropicCitationWebSearchResultLocationParam,
        zAnthropicCitationSearchResultLocationParam
    ])).nullish(),
    text: z.string(),
    type: z.enum(['text'])
});

export const zAnthropicSearchResultBlockParam = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    citations: z.object({
        enabled: z.boolean().optional()
    }).optional(),
    content: z.array(zAnthropicTextBlockParam),
    source: z.string(),
    title: z.string(),
    type: z.enum(['search_result'])
});

export const zAnthropicTextCitation = z.discriminatedUnion('type', [
    zAnthropicCitationCharLocation.extend({ type: z.literal('char_location') }),
    zAnthropicCitationPageLocation.extend({ type: z.literal('page_location') }),
    zAnthropicCitationContentBlockLocation.extend({ type: z.literal('content_block_location') }),
    zAnthropicCitationWebSearchResultLocation.extend({ type: z.literal('web_search_result_location') }),
    zAnthropicCitationSearchResultLocation.extend({ type: z.literal('search_result_location') })
]);

export const zAnthropicTextBlock = z.object({
    citations: z.array(zAnthropicTextCitation).nullable(),
    text: z.string(),
    type: z.union([
        z.enum(['text']),
        z.string()
    ])
});

export const zAnthropicTextEditorCodeExecutionCreateResult = z.object({
    is_file_update: z.boolean(),
    type: z.union([
        z.enum(['text_editor_code_execution_create_result']),
        z.string()
    ])
});

export const zAnthropicTextEditorCodeExecutionStrReplaceResult = z.object({
    lines: z.array(z.string()).nullable(),
    new_lines: z.int().nullable(),
    new_start: z.int().nullable(),
    old_lines: z.int().nullable(),
    old_start: z.int().nullable(),
    type: z.union([
        z.enum(['text_editor_code_execution_str_replace_result']),
        z.string()
    ])
});

export const zAnthropicTextEditorCodeExecutionToolResultError = z.object({
    error_code: z.union([
        z.enum([
            'invalid_tool_input',
            'unavailable',
            'too_many_requests',
            'execution_time_exceeded',
            'file_not_found'
        ]),
        z.string()
    ]),
    error_message: z.string().nullable(),
    type: z.union([
        z.enum(['text_editor_code_execution_tool_result_error']),
        z.string()
    ])
});

export const zAnthropicTextEditorCodeExecutionViewResult = z.object({
    content: z.string(),
    file_type: z.union([
        z.enum([
            'text',
            'image',
            'pdf'
        ]),
        z.string()
    ]),
    num_lines: z.int().nullable(),
    start_line: z.int().nullable(),
    total_lines: z.int().nullable(),
    type: z.union([
        z.enum(['text_editor_code_execution_view_result']),
        z.string()
    ])
});

export const zAnthropicTextEditorCodeExecutionContent = z.discriminatedUnion('type', [
    zAnthropicTextEditorCodeExecutionToolResultError.extend({ type: z.literal('text_editor_code_execution_tool_result_error') }),
    zAnthropicTextEditorCodeExecutionViewResult.extend({ type: z.literal('text_editor_code_execution_view_result') }),
    zAnthropicTextEditorCodeExecutionCreateResult.extend({ type: z.literal('text_editor_code_execution_create_result') }),
    zAnthropicTextEditorCodeExecutionStrReplaceResult.extend({ type: z.literal('text_editor_code_execution_str_replace_result') })
]);

export const zAnthropicTextEditorCodeExecutionToolResult = z.object({
    content: zAnthropicTextEditorCodeExecutionContent,
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['text_editor_code_execution_tool_result']),
        z.string()
    ])
});

export const zAnthropicThinkingBlock = z.object({
    signature: z.string(),
    thinking: z.string(),
    type: z.union([
        z.enum(['thinking']),
        z.string()
    ])
});

export const zAnthropicThinkingBlockBinding = z.strictObject({
    mismatch_behavior: z.enum(['error', 'drop_block']).nullish(),
    prefix_mismatch_behavior: z.enum(['error', 'drop_block']).nullish()
}).nullable();

export const zAnthropicThinkingDisplay = z.enum([
    'summarized',
    'omitted',
    'updates'
]).nullable();

export const zAnthropicThinkingTurns = z.object({
    type: z.enum(['thinking_turns']),
    value: z.int()
});

export const zAnthropicToolReference = z.object({
    tool_name: z.string(),
    type: z.union([
        z.enum(['tool_reference']),
        z.string()
    ])
});

export const zAnthropicToolSearchResult = z.object({
    tool_references: z.array(zAnthropicToolReference),
    type: z.union([
        z.enum(['tool_search_tool_search_result']),
        z.string()
    ])
});

export const zAnthropicToolSearchResultError = z.object({
    error_code: zAnthropicServerToolErrorCode,
    error_message: z.string().nullable(),
    type: z.union([
        z.enum(['tool_search_tool_result_error']),
        z.string()
    ])
});

export const zAnthropicToolSearchContent = z.discriminatedUnion('type', [
    zAnthropicToolSearchResultError.extend({ type: z.literal('tool_search_tool_result_error') }),
    zAnthropicToolSearchResult.extend({ type: z.literal('tool_search_tool_search_result') })
]);

export const zAnthropicToolSearchToolBm25 = z.object({
    allowed_callers: zAnthropicAllowedCallers.optional(),
    cache_control: zAnthropicCacheControlDirective.optional(),
    defer_loading: z.boolean().optional(),
    name: z.enum(['tool_search_tool_bm25']),
    strict: z.boolean().optional(),
    type: z.enum(['tool_search_tool_bm25_20251119', 'tool_search_tool_bm25'])
});

export const zAnthropicToolSearchToolRegex = z.object({
    allowed_callers: zAnthropicAllowedCallers.optional(),
    cache_control: zAnthropicCacheControlDirective.optional(),
    defer_loading: z.boolean().optional(),
    name: z.enum(['tool_search_tool_regex']),
    strict: z.boolean().optional(),
    type: z.enum(['tool_search_tool_regex_20251119', 'tool_search_tool_regex'])
});

export const zAnthropicToolSearchToolResult = z.object({
    content: zAnthropicToolSearchContent,
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['tool_search_tool_result']),
        z.string()
    ])
});

export const zAnthropicToolUseBlock = z.object({
    caller: zAnthropicCaller,
    id: z.string(),
    input: z.unknown().optional(),
    name: z.string(),
    type: z.union([
        z.enum(['tool_use']),
        z.string()
    ])
});

export const zAnthropicToolUsesKeep = z.object({
    type: z.enum(['tool_uses']),
    value: z.int()
});

export const zAnthropicToolUsesTrigger = z.object({
    type: z.enum(['tool_uses']),
    value: z.int()
});

export const zAnthropicUnknownUsageIteration = zAnthropicBaseUsageIteration.and(z.object({
    type: z.string()
}));

export const zAnthropicUrlImageSource = z.object({
    type: z.enum(['url']),
    url: z.string()
});

export const zAnthropicImageBlockParam = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    source: z.discriminatedUnion('type', [
        zAnthropicBase64ImageSource.extend({ type: z.literal('base64') }),
        zAnthropicUrlImageSource.extend({ type: z.literal('url') }),
        zAnthropicFileDocumentSource.extend({ type: z.literal('file') })
    ]),
    type: z.enum(['image'])
});

export const zAnthropicUrlPdfSource = z.object({
    type: z.enum(['url']),
    url: z.string()
});

export const zAnthropicDocumentBlockParam = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    citations: z.object({
        enabled: z.boolean().optional()
    }).nullish(),
    context: z.string().nullish(),
    source: z.union([
        zAnthropicBase64PdfSource,
        zAnthropicPlainTextSource,
        z.object({
            content: z.union([
                z.string(),
                z.array(z.union([zAnthropicTextBlockParam, zAnthropicImageBlockParam]))
            ]),
            type: z.enum(['content'])
        }),
        zAnthropicUrlPdfSource,
        zAnthropicFileDocumentSource
    ]),
    title: z.string().nullish(),
    type: z.enum(['document'])
});

export const zAnthropicUsage = z.object({
    cache_creation: zAnthropicCacheCreation,
    cache_creation_input_tokens: z.int().nullable(),
    cache_read_input_tokens: z.int().nullable(),
    inference_geo: z.string().nullable(),
    input_tokens: z.int(),
    output_tokens: z.int(),
    output_tokens_details: zAnthropicOutputTokensDetails,
    server_tool_use: zAnthropicServerToolUsage,
    service_tier: zAnthropicServiceTier
});

export const zAnthropicUsageIteration = z.union([
    zAnthropicCompactionUsageIteration,
    zAnthropicMessageUsageIteration,
    zAnthropicAdvisorMessageUsageIteration,
    zAnthropicUnknownUsageIteration
]);

export const zAnthropicWebFetchBlock = z.object({
    content: zAnthropicDocumentBlock,
    retrieved_at: z.string().nullable(),
    type: z.union([
        z.enum(['web_fetch_result']),
        z.string()
    ]),
    url: z.string()
});

export const zAnthropicWebFetchToolResultError = z.object({
    error_code: z.union([
        z.enum([
            'content_too_large',
            'invalid_tool_input',
            'url_too_long',
            'url_not_allowed',
            'url_not_in_prior_context',
            'url_not_accessible',
            'unsupported_content_type',
            'too_many_requests',
            'max_uses_exceeded',
            'unavailable'
        ]),
        z.string()
    ]),
    type: z.union([
        z.enum(['web_fetch_tool_result_error']),
        z.string()
    ])
});

export const zAnthropicWebFetchContent = z.discriminatedUnion('type', [
    zAnthropicWebFetchToolResultError.extend({ type: z.literal('web_fetch_tool_result_error') }),
    zAnthropicWebFetchBlock.extend({ type: z.literal('web_fetch_result') })
]);

export const zAnthropicWebFetchToolResult = z.object({
    caller: zAnthropicCaller,
    content: zAnthropicWebFetchContent,
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['web_fetch_tool_result']),
        z.string()
    ])
});

export const zAnthropicWebSearchResult = z.object({
    encrypted_content: z.string(),
    page_age: z.string().nullable(),
    title: z.string(),
    type: z.union([
        z.enum(['web_search_result']),
        z.string()
    ]),
    url: z.string()
});

export const zAnthropicWebSearchResultBlockParam = z.object({
    encrypted_content: z.string(),
    page_age: z.string().nullish(),
    title: z.string(),
    type: z.enum(['web_search_result']),
    url: z.string()
});

export const zAnthropicWebSearchToolResultError = z.object({
    error_code: z.union([
        z.enum([
            'invalid_tool_input',
            'unavailable',
            'max_uses_exceeded',
            'too_many_requests',
            'query_too_long',
            'request_too_large'
        ]),
        z.string()
    ]),
    type: z.union([
        z.enum(['web_search_tool_result_error']),
        z.string()
    ])
});

export const zAnthropicWebSearchToolResult = z.object({
    caller: zAnthropicCaller,
    content: z.union([
        z.array(zAnthropicWebSearchResult),
        zAnthropicWebSearchToolResultError
    ]),
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['web_search_tool_result']),
        z.string()
    ])
});

export const zAnthropicWebSearchToolUserLocation = z.object({
    city: z.string().nullish(),
    country: z.string().nullish(),
    region: z.string().nullish(),
    timezone: z.string().nullish(),
    type: z.enum(['approximate'])
}).nullable();

/**
 * An Anthropic tool definition: a client-defined tool with a JSON Schema `input_schema`, or a server tool (bash, text editor, web search).
 */
export const zAnthropicToolUnion = z.union([
    z.object({
        cache_control: zAnthropicCacheControlDirective.optional(),
        defer_loading: z.boolean().optional(),
        description: z.string().optional(),
        input_schema: z.object({
            properties: z.unknown().optional(),
            required: z.array(z.string()).nullish(),
            type: z.enum(['object'])
        }),
        name: z.string(),
        strict: z.boolean().optional(),
        type: z.enum(['custom']).optional()
    }),
    z.object({
        cache_control: zAnthropicCacheControlDirective.optional(),
        name: z.enum(['bash']),
        type: z.enum(['bash_20250124'])
    }),
    z.object({
        cache_control: zAnthropicCacheControlDirective.optional(),
        name: z.enum(['str_replace_editor']),
        type: z.enum(['text_editor_20250124'])
    }),
    z.object({
        allowed_domains: z.array(z.string()).nullish(),
        blocked_domains: z.array(z.string()).nullish(),
        cache_control: zAnthropicCacheControlDirective.optional(),
        max_uses: z.int().nullish(),
        name: z.enum(['web_search']),
        type: z.enum(['web_search_20250305']),
        user_location: zAnthropicWebSearchToolUserLocation.optional()
    }),
    z.object({
        allowed_callers: zAnthropicAllowedCallers.optional(),
        allowed_domains: z.array(z.string()).nullish(),
        blocked_domains: z.array(z.string()).nullish(),
        cache_control: zAnthropicCacheControlDirective.optional(),
        max_uses: z.int().nullish(),
        name: z.enum(['web_search']),
        type: z.enum(['web_search_20260209']),
        user_location: zAnthropicWebSearchToolUserLocation.optional()
    })
]);

/**
 * Canonical OpenRouter error type, stable across all API formats
 */
export const zApiErrorType = z.union([
    z.enum([
        'context_length_exceeded',
        'max_tokens_exceeded',
        'token_limit_exceeded',
        'string_too_long',
        'authentication',
        'permission_denied',
        'payment_required',
        'rate_limit_exceeded',
        'provider_overloaded',
        'provider_unavailable',
        'invalid_request',
        'invalid_prompt',
        'not_found',
        'precondition_failed',
        'payload_too_large',
        'unprocessable',
        'content_policy_violation',
        'refusal',
        'invalid_image',
        'image_too_large',
        'image_too_small',
        'unsupported_image_format',
        'image_not_found',
        'image_download_failed',
        'server',
        'timeout',
        'unmapped'
    ]),
    z.string()
]);

/**
 * Error response from the Anthropic Messages API
 */
export const zAnthropicMessagesErrorResponse = z.object({
    error: z.object({
        error_type: zApiErrorType.optional(),
        message: z.string(),
        type: z.union([
            z.enum([
                'invalid_request_error',
                'authentication_error',
                'permission_error',
                'not_found_error',
                'rate_limit_error',
                'api_error',
                'overloaded_error',
                'billing_error',
                'timeout_error'
            ]),
            z.string()
        ])
    }),
    metadata: z.record(z.string(), z.unknown()).optional(),
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    request_id: z.string().nullable(),
    type: z.union([
        z.enum(['error']),
        z.string()
    ])
});

/**
 * Incremental chunk of `operation.diff` for an `apply_patch_call`. Matches OpenAI's streaming shape.
 */
export const zApplyPatchCallOperationDiffDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.apply_patch_call_operation_diff.delta']),
        z.string()
    ])
});

/**
 * Emitted when `operation.diff` streaming completes for an `apply_patch_call`.
 */
export const zApplyPatchCallOperationDiffDoneEvent = z.object({
    diff: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.apply_patch_call_operation_diff.done']),
        z.string()
    ])
});

/**
 * The client's echo of an `apply_patch_call` after applying the patch. `output` is an optional human-readable log; `status` is `completed` when the patch was applied successfully, `failed` otherwise.
 */
export const zApplyPatchCallOutputItem = z.object({
    call_id: z.string(),
    id: z.string().nullish(),
    output: z.string().nullish(),
    status: z.union([
        z.enum(['completed', 'failed']),
        z.string()
    ]),
    type: z.union([
        z.enum(['apply_patch_call_output']),
        z.string()
    ])
});

/**
 * Lifecycle state of an `apply_patch_call` output item.
 */
export const zApplyPatchCallStatus = z.union([
    z.enum(['in_progress', 'completed']),
    z.string()
]);

/**
 * The `create_file` variant of an `apply_patch_call.operation`. Carries a V4A diff describing the new file contents.
 */
export const zApplyPatchCreateFileOperation = z.object({
    diff: z.string(),
    path: z.string(),
    type: z.union([
        z.enum(['create_file']),
        z.string()
    ])
});

/**
 * The `delete_file` variant of an `apply_patch_call.operation`. Identifies the file to remove; no diff is required.
 */
export const zApplyPatchDeleteFileOperation = z.object({
    path: z.string(),
    type: z.union([
        z.enum(['delete_file']),
        z.string()
    ])
});

/**
 * Which apply_patch engine to use. "auto" (default) uses native passthrough when the endpoint advertises native apply_patch support, otherwise falls back to OpenRouter's HITL validator. "native" forces native passthrough — when the endpoint does not support native, the request falls back to HITL. "openrouter" always runs the HITL validator. Native passthrough streams the diff incrementally via `apply_patch_call_operation_diff.delta` events; HITL buffers the diff for atomic delivery as a single delta.
 */
export const zApplyPatchEngineEnum = z.enum([
    'auto',
    'native',
    'openrouter'
]);

/**
 * Apply patch tool configuration
 */
export const zApplyPatchServerTool = z.object({
    type: z.union([
        z.enum(['apply_patch']),
        z.string()
    ])
});

/**
 * Configuration for the openrouter:apply_patch server tool
 */
export const zApplyPatchServerToolConfig = z.object({
    engine: zApplyPatchEngineEnum.optional()
});

/**
 * OpenRouter built-in server tool: validates V4A diff patches for file operations (create, update, delete). Restricted to the Responses API.
 */
export const zApplyPatchServerToolOpenRouter = z.object({
    parameters: zApplyPatchServerToolConfig.optional(),
    type: z.enum(['openrouter:apply_patch'])
});

/**
 * The `update_file` variant of an `apply_patch_call.operation`. Carries a V4A diff describing edits to an existing file.
 */
export const zApplyPatchUpdateFileOperation = z.object({
    diff: z.string(),
    path: z.string(),
    type: z.union([
        z.enum(['update_file']),
        z.string()
    ])
});

/**
 * The patch operation requested by an `apply_patch_call`. `create_file` and `update_file` carry a V4A diff; `delete_file` omits it.
 */
export const zApplyPatchCallOperation = z.discriminatedUnion('type', [
    zApplyPatchCreateFileOperation.extend({ type: z.literal('create_file') }),
    zApplyPatchUpdateFileOperation.extend({ type: z.literal('update_file') }),
    zApplyPatchDeleteFileOperation.extend({ type: z.literal('delete_file') })
]);

/**
 * A tool call emitted by the model requesting a V4A patch operation. The client applies the patch and echoes an `apply_patch_call_output` on the next turn.
 */
export const zApplyPatchCallItem = z.object({
    call_id: z.string(),
    id: z.string().nullish(),
    operation: zApplyPatchCallOperation,
    status: zApplyPatchCallStatus,
    type: z.union([
        z.enum(['apply_patch_call']),
        z.string()
    ])
});

export const zArmorEnvironmentEntry = z.object({
    name: z.string().min(1).max(120),
    value: z.string().max(4000)
});

export const zArmorRule = z.object({
    id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/),
    instructions: z.string().min(1).max(8000),
    name: z.string().min(1).max(120).optional(),
    threshold: z.number().optional()
});

export const zArmorAutoMode = z.object({
    allow: z.array(z.union([z.string().min(1).max(8122), zArmorRule])).optional(),
    environment: z.array(z.union([z.string().min(1).max(4122), zArmorEnvironmentEntry])).optional(),
    hard_deny: z.array(z.union([z.string().min(1).max(8122), zArmorRule])).optional(),
    soft_deny: z.array(z.union([z.string().min(1).max(8122), zArmorRule])).optional()
});

/**
 * The Armor context: Claude Code's `classifier_context` (v1), with `auto_mode.{hard_deny,soft_deny,allow}` rules as strings or `{ id, instructions, threshold? }` objects and `auto_mode.environment` entries as `"Name: value"` strings or `{ name, value }` objects. `threshold` applies when Armor evaluates; when the provider evaluates natively (Anthropic dangerous-tool-use beta) rules are judged at the provider's own boundary.
 */
export const zArmorContext = z.object({
    auto_mode: zArmorAutoMode.optional(),
    v: z.literal(1)
});

/**
 * Evaluates every client tool call the model emits against a rule stack (hard-deny, soft-deny, allow) before it reaches the caller. The stack merges the workspace guardrail, this plugin, and any Anthropic `safeguards`; on endpoints that support Anthropic's `dangerous-tool-use` beta the evaluation is native, elsewhere it is one decisions call per tool call. Evaluation is not billed during the beta. Verdicts are reported as `safeguard_results`.
 */
export const zArmorPlugin = z.strictObject({
    classifier_context: zArmorContext.optional(),
    enabled: z.boolean().optional(),
    evaluate_native_tools: z.boolean().optional(),
    id: z.enum(['armor']),
    mode: z.enum(['enforce', 'audit']).optional(),
    on_error: z.enum(['log', 'block']).optional(),
    output_mode: z.enum([
        'text',
        'custom_item',
        'claude_code_compatibility'
    ]).optional(),
    use_cc_style_default_rules: z.boolean().optional()
});

/**
 * The outcome of OpenRouter Armor for each client tool call of the response, keyed by tool-call id, in the same shape Anthropic reports its server-side safeguards.
 */
export const zArmorSafeguardResult = z.object({
    status: z.object({
        tool_uses: z.record(z.string(), z.union([
            z.object({
                explanation: z.string().optional(),
                outcome: z.union([
                    z.enum(['flagged', 'not_flagged']),
                    z.string()
                ]),
                type: z.union([
                    z.enum(['evaluated']),
                    z.string()
                ])
            }),
            z.object({
                type: z.union([
                    z.enum(['skipped']),
                    z.string()
                ])
            }),
            z.object({
                reason: z.string(),
                type: z.union([
                    z.enum(['unavailable']),
                    z.string()
                ])
            })
        ])),
        type: z.union([
            z.enum(['available']),
            z.string()
        ])
    }),
    type: z.union([
        z.enum(['dangerous_tool_use']),
        z.string()
    ])
});

export const zAutoBetaRouterPlugin = z.object({
    allowed_models: z.array(z.string().max(1024)).max(1024).optional(),
    cost_quality_tradeoff: z.int().gte(0).lte(10).optional(),
    cost_tier: z.enum([
        'low',
        'medium',
        'high',
        'xhigh',
        'max'
    ]).optional(),
    enabled: z.boolean().optional(),
    excluded_models: z.array(z.string().max(1024)).max(1024).optional(),
    id: z.enum(['auto-beta-router'])
});

export const zAutoRouterPlugin = z.object({
    allowed_models: z.array(z.string().max(1024)).max(1024).optional(),
    cost_quality_tradeoff: z.int().gte(0).lte(10).optional(),
    cost_tier: z.enum([
        'low',
        'medium',
        'high',
        'xhigh',
        'max'
    ]).optional(),
    enabled: z.boolean().optional(),
    excluded_models: z.array(z.string().max(1024)).max(1024).optional(),
    id: z.enum(['auto-router']),
    pin_model: z.boolean().optional()
});

/**
 * Error data for BadGatewayResponse
 */
export const zBadGatewayResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Bad Gateway - Provider/upstream API failure
 */
export const zBadGatewayResponse = z.object({
    error: zBadGatewayResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Error data for BadRequestResponse
 */
export const zBadRequestResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Bad Request - Invalid request parameters or malformed input
 */
export const zBadRequestResponse = z.object({
    error: zBadRequestResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Event emitted when a custom tool call's freeform input is being streamed. Mirrors `response.function_call_arguments.delta` but for `custom` tools whose input is opaque text rather than JSON arguments.
 */
export const zBaseCustomToolCallInputDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.custom_tool_call_input.delta']),
        z.string()
    ])
});

/**
 * Event emitted when a custom tool call's freeform input streaming is complete. Mirrors `response.function_call_arguments.done` but for `custom` tools.
 */
export const zBaseCustomToolCallInputDoneEvent = z.object({
    input: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.custom_tool_call_input.done']),
        z.string()
    ])
});

/**
 * Event emitted when an error occurs during streaming
 */
export const zBaseErrorEvent = z.object({
    code: z.string().nullable(),
    message: z.string(),
    param: z.string().nullable(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['error']),
        z.string()
    ])
});

/**
 * Event emitted when function call arguments are being streamed
 */
export const zBaseFunctionCallArgsDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.function_call_arguments.delta']),
        z.string()
    ])
});

/**
 * Event emitted when function call arguments streaming is complete
 */
export const zBaseFunctionCallArgsDoneEvent = z.object({
    arguments: z.string(),
    item_id: z.string(),
    name: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.function_call_arguments.done']),
        z.string()
    ])
});

/**
 * Event emitted when reasoning text delta is streamed
 */
export const zBaseReasoningDeltaEvent = z.object({
    content_index: z.int(),
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.reasoning_text.delta']),
        z.string()
    ])
});

/**
 * Event emitted when reasoning text streaming is complete
 */
export const zBaseReasoningDoneEvent = z.object({
    content_index: z.int(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    text: z.string(),
    type: z.union([
        z.enum(['response.reasoning_text.done']),
        z.string()
    ])
});

/**
 * Event emitted when reasoning summary text delta is streamed
 */
export const zBaseReasoningSummaryTextDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    summary_index: z.int(),
    type: z.union([
        z.enum(['response.reasoning_summary_text.delta']),
        z.string()
    ])
});

/**
 * Event emitted when reasoning summary text streaming is complete
 */
export const zBaseReasoningSummaryTextDoneEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    summary_index: z.int(),
    text: z.string(),
    type: z.union([
        z.enum(['response.reasoning_summary_text.done']),
        z.string()
    ])
});

/**
 * Event emitted when a refusal delta is streamed
 */
export const zBaseRefusalDeltaEvent = z.object({
    content_index: z.int(),
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.refusal.delta']),
        z.string()
    ])
});

/**
 * Event emitted when refusal streaming is complete
 */
export const zBaseRefusalDoneEvent = z.object({
    content_index: z.int(),
    item_id: z.string(),
    output_index: z.int(),
    refusal: z.string(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.refusal.done']),
        z.string()
    ])
});

/**
 * Which bash engine to use. "openrouter" runs commands server-side in the OpenRouter sandbox. "auto" (default) and "native" use native passthrough, returning the tool call to your application to run client-side; OpenRouter does not execute the commands.
 */
export const zBashServerToolEngine = z.enum([
    'auto',
    'native',
    'openrouter'
]);

/**
 * A supported-or-not flag. Present means the parameter is accepted.
 */
export const zBooleanCapability = z.object({
    type: z.union([
        z.enum(['boolean']),
        z.string()
    ])
});

/**
 * Generated images from image generation models
 */
export const zChatAssistantImages = z.array(z.object({
    image_url: z.object({
        url: z.string()
    })
}));

/**
 * Audio output data or reference
 */
export const zChatAudioOutput = z.object({
    data: z.string().optional(),
    expires_at: z.int().optional(),
    id: z.string().optional(),
    transcript: z.string().optional()
});

/**
 * Audio input content part. Supported audio formats vary by provider.
 */
export const zChatContentAudio = z.object({
    input_audio: z.object({
        data: z.string(),
        format: z.string()
    }),
    type: z.union([
        z.enum(['input_audio']),
        z.string()
    ])
});

/**
 * Anthropic-style cache breakpoint for the content part. Interchangeable with the OpenAI-style `prompt_cache_breakpoint` marker: OpenRouter converts between the two based on the provider serving the request.
 */
export const zChatContentCacheControl = zAnthropicCacheControlDirective.and(z.record(z.string(), z.unknown()));

/**
 * File content part for document processing
 */
export const zChatContentFile = z.object({
    file: z.object({
        file_data: z.string().optional(),
        file_id: z.string().optional(),
        filename: z.string().optional()
    }),
    type: z.union([
        z.enum(['file']),
        z.string()
    ])
});

/**
 * Image content part for vision models
 */
export const zChatContentImage = z.object({
    image_url: z.object({
        detail: z.union([
            z.enum([
                'auto',
                'low',
                'high',
                'original'
            ]),
            z.string()
        ]).optional(),
        url: z.string()
    }),
    type: z.union([
        z.enum(['image_url']),
        z.string()
    ])
});

/**
 * Video input object
 */
export const zChatContentVideoInput = z.object({
    processing: z.union([
        z.enum(['agentic', 'static']),
        z.string()
    ]).optional(),
    url: z.string()
});

/**
 * Video input content part
 */
export const zChatContentVideo = z.object({
    type: z.union([
        z.enum(['video_url']),
        z.string()
    ]),
    video_url: zChatContentVideoInput
});

/**
 * Debug options for inspecting request transformations (streaming only)
 */
export const zChatDebugOptions = z.object({
    echo_upstream_body: z.boolean().optional()
});

/**
 * Generic OpenRouter server-tool envelope. `type` names a registered server tool (canonical `openrouter:*` form or a registered shorthand); `parameters` carries tool-specific configuration validated against the tool definition.
 */
export const zChatDynamicServerTool = z.object({
    parameters: z.record(z.string(), z.unknown()).optional(),
    type: z.string()
});

export const zChatFinishReasonEnum = z.union([
    z.enum([
        'tool_calls',
        'stop',
        'length',
        'content_filter',
        'error'
    ]),
    z.string()
]).nullable();

/**
 * Custom grammar response format
 */
export const zChatFormatGrammarConfig = z.object({
    grammar: z.string(),
    type: z.enum(['grammar'])
});

/**
 * JSON object response format
 */
export const zChatFormatJsonObjectConfig = z.object({
    type: z.enum(['json_object'])
});

/**
 * Python code response format
 */
export const zChatFormatPythonConfig = z.object({
    type: z.enum(['python'])
});

/**
 * Default text response format
 */
export const zChatFormatTextConfig = z.object({
    type: z.enum(['text'])
});

/**
 * JSON Schema configuration object
 */
export const zChatJsonSchemaConfig = z.object({
    description: z.string().optional(),
    name: z.string().max(64),
    schema: z.record(z.string(), z.unknown()).optional(),
    strict: z.boolean().nullish()
});

/**
 * JSON Schema response format for structured outputs
 */
export const zChatFormatJsonSchemaConfig = z.object({
    json_schema: zChatJsonSchemaConfig,
    type: z.enum(['json_schema'])
});

/**
 * Named tool choice for specific function
 */
export const zChatNamedToolChoice = z.object({
    function: z.object({
        name: z.string()
    }),
    type: z.enum(['function'])
});

export const zChatReasoningSummaryVerbosityEnum = z.enum([
    'auto',
    'concise',
    'detailed'
]).nullable();

/**
 * OpenRouter extension: force a specific server tool by naming it directly in `tool_choice.type` instead of wrapping it in `{ type: "function", function: { name } }`.
 */
export const zChatServerToolChoice = z.object({
    type: z.string()
});

/**
 * Streaming configuration options
 */
export const zChatStreamOptions = z.object({
    include_usage: z.boolean().optional()
}).nullable();

/**
 * Tool call delta for streaming responses
 */
export const zChatStreamToolCall = z.object({
    function: z.object({
        arguments: z.string().optional(),
        name: z.string().optional()
    }).optional(),
    id: z.string().optional(),
    index: z.int(),
    type: z.union([
        z.enum(['function']),
        z.string()
    ]).optional()
});

/**
 * Token log probability information
 */
export const zChatTokenLogprob = z.object({
    bytes: z.array(z.int()).nullable(),
    logprob: z.number(),
    token: z.string(),
    top_logprobs: z.array(z.object({
        bytes: z.array(z.int()).nullable(),
        logprob: z.number(),
        token: z.string()
    }))
});

/**
 * Log probabilities for the completion
 */
export const zChatTokenLogprobs = z.object({
    content: z.array(zChatTokenLogprob).nullable(),
    refusal: z.array(zChatTokenLogprob).nullish()
}).nullable();

/**
 * Tool call made by the assistant
 */
export const zChatToolCall = z.object({
    function: z.object({
        arguments: z.string(),
        name: z.string()
    }),
    id: z.string(),
    type: z.union([
        z.enum(['function']),
        z.string()
    ])
});

/**
 * Tool choice configuration
 */
export const zChatToolChoice = z.union([
    z.enum(['none']),
    z.enum(['auto']),
    z.enum(['required']),
    zChatNamedToolChoice,
    zChatServerToolChoice
]);

/**
 * Error data for ClientClosedRequestResponse
 */
export const zClientClosedRequestResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Client Closed Request - The caller cancelled the request
 */
export const zClientClosedRequestResponse = z.object({
    error: zClientClosedRequestResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

export const zCodeInterpreterFileOutput = z.object({
    download_url: z.string().optional(),
    error_code: z.string().nullish(),
    expires_at: z.string().optional(),
    filename: z.string().optional(),
    id: z.string().optional(),
    media_type: z.string().optional(),
    sha256: z.string().optional(),
    size_bytes: z.int().optional(),
    status: z.string().optional(),
    type: z.union([
        z.enum(['file']),
        z.string()
    ])
});

export const zCodeInterpreterImageOutput = z.object({
    type: z.union([
        z.enum(['image']),
        z.string()
    ]),
    url: z.string()
});

export const zCodeInterpreterLogsOutput = z.object({
    logs: z.string(),
    type: z.union([
        z.enum(['logs']),
        z.string()
    ])
});

/**
 * Code interpreter tool configuration. An existing container id or `container.file_ids` requires BYOK (your own OpenAI key); requests on OpenRouter credits must use `auto` with no `file_ids`.
 */
export const zCodeInterpreterServerTool = z.object({
    container: z.union([
        z.string(),
        z.object({
            file_ids: z.array(z.string()).optional(),
            memory_limit: z.union([
                z.enum([
                    '1g',
                    '4g',
                    '16g',
                    '64g'
                ]),
                z.string()
            ]).nullish(),
            type: z.union([
                z.enum(['auto']),
                z.string()
            ])
        })
    ]),
    type: z.union([
        z.enum(['code_interpreter']),
        z.string()
    ])
});

/**
 * Local shell tool configuration
 */
export const zCodexLocalShellTool = z.object({
    type: z.union([
        z.enum(['local_shell']),
        z.string()
    ])
});

/**
 * A context compaction marker with encrypted summary
 */
export const zCompactionItem = z.object({
    encrypted_content: z.string(),
    id: z.string().nullish(),
    type: z.enum(['compaction'])
});

/**
 * Asks the model to compact the preceding input into a compaction item
 */
export const zCompactionTriggerItem = z.object({
    type: z.enum(['compaction_trigger'])
});

/**
 * A compound filter that combines multiple comparison or compound filters
 */
export const zCompoundFilter = z.object({
    filters: z.array(z.record(z.string(), z.unknown())),
    type: z.union([
        z.enum(['and', 'or']),
        z.string()
    ])
});

/**
 * Computer use preview tool configuration
 */
export const zComputerUseServerTool = z.object({
    display_height: z.int(),
    display_width: z.int(),
    environment: z.union([
        z.enum([
            'windows',
            'mac',
            'linux',
            'ubuntu',
            'browser'
        ]),
        z.string()
    ]),
    type: z.union([
        z.enum(['computer_use_preview']),
        z.string()
    ])
});

/**
 * Reasoning settings applied from this point in the conversation onward
 */
export const zConfigurationUpdateReasoning = z.object({
    effort: z.union([
        z.enum([
            'max',
            'xhigh',
            'high',
            'medium',
            'low',
            'minimal',
            'none'
        ]),
        z.string()
    ])
});

/**
 * Mid-conversation configuration update. Changes reasoning effort from this point onward without invalidating the prompt cache for the preceding turns.
 */
export const zConfigurationUpdate = z.strictObject({
    reasoning: zConfigurationUpdateReasoning
});

/**
 * Changes reasoning effort from this point in the conversation onward without invalidating the prompt cache for the preceding items. Place it before the user message it should apply to; it stays in effect until another configuration update. Two adjacent configuration updates are rejected. Only supported by models that accept mid-conversation effort changes.
 */
export const zConfigurationUpdateItem = z.object({
    id: z.string().nullish(),
    reasoning: zConfigurationUpdateReasoning,
    type: z.union([
        z.enum(['configuration_update']),
        z.string()
    ])
});

/**
 * Error data for ConflictResponse
 */
export const zConflictResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Conflict - Resource conflict or concurrent modification
 */
export const zConflictResponse = z.object({
    error: zConflictResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Workspace file ids (or_file_…) to attach into the container before the first command runs. Each file is copied to the container home as a writable copy named {last 8 characters of the file id}-{base filename} (a file stored as data/report.csv with id or_file_…NR6q4V8w attaches to ~/NR6q4V8w-report.csv), so same-named files never collide; the source document is never modified. Unknown, foreign, or malformed ids fail the request with a 400 before any command executes. Max 20 ids.
 */
export const zContainerFileIds = z.array(z.string().min(1)).max(20);

/**
 * Network egress policy for the container. "disabled" blocks all outbound internet; "allowlist" permits only hosts matching the listed hostnames or * glob patterns (ports 80/443, DNS via Cloudflare resolvers). The policy is fixed when a container starts: sending a different policy to a warm container fails the request with a 409. Omitted: defaults to "disabled" (no outbound internet). For unrestricted egress, use an allowlist of ["*"].
 */
export const zContainerNetworkPolicy = z.union([
    z.object({
        type: z.enum(['disabled'])
    }),
    z.object({
        allowed_domains: z.array(z.string().min(1).max(253).regex(/^(?![-.])(?!.*[-.]$)(?!.*(?:\.\.|\.-|-\.))(?!.*[^.]{64})[a-z0-9*.-]+$/)).min(1).max(50),
        type: z.enum(['allowlist'])
    })
]);

/**
 * An OpenRouter-managed, auto-provisioned ephemeral container.
 */
export const zContainerAutoEnvironment = z.object({
    file_ids: zContainerFileIds.optional(),
    network_policy: zContainerNetworkPolicy.optional(),
    type: z.enum(['container_auto'])
});

/**
 * Reference to a container by its canonical id — a previously returned container_id or a fresh name to create a persistent container.
 */
export const zContainerReferenceEnvironment = z.object({
    container_id: z.string().min(1).max(40).regex(/^[\w-]+$/),
    file_ids: zContainerFileIds.optional(),
    network_policy: zContainerNetworkPolicy.optional(),
    type: z.enum(['container_reference'])
});

/**
 * Execution environment for the bash server tool.
 */
export const zBashServerToolEnvironment = z.discriminatedUnion('type', [
    zContainerAutoEnvironment.extend({ type: z.literal('container_auto') }),
    zContainerReferenceEnvironment.extend({ type: z.literal('container_reference') })
]);

/**
 * Configuration for the openrouter:bash server tool
 */
export const zBashServerToolConfig = z.object({
    engine: zBashServerToolEngine.optional(),
    environment: zBashServerToolEnvironment.optional()
});

/**
 * OpenRouter built-in server tool: runs shell commands server-side in a sandboxed container
 */
export const zBashServerTool = z.object({
    parameters: zBashServerToolConfig.optional(),
    type: z.enum(['openrouter:bash'])
});

export const zContentPartAudio = z.object({
    audio_url: z.object({
        url: z.string()
    }),
    type: z.enum(['audio_url'])
});

export const zContentPartImage = z.object({
    image_url: z.object({
        url: z.string()
    }),
    type: z.enum(['image_url'])
});

export const zContentPartVideo = z.object({
    type: z.enum(['video_url']),
    video_url: z.object({
        url: z.string()
    })
});

/**
 * A context compaction marker with an optional encrypted summary
 */
export const zContextCompactionItem = z.object({
    encrypted_content: z.string().nullish(),
    id: z.string().nullish(),
    type: z.enum(['context_compaction'])
});

/**
 * The compression engine to use. Defaults to "middle-out".
 */
export const zContextCompressionEngine = z.enum(['middle-out']);

export const zContextCompressionPlugin = z.object({
    enabled: z.boolean().optional(),
    engine: zContextCompressionEngine.optional(),
    id: z.enum(['context-compression'])
});

/**
 * Breakdown of upstream inference costs
 */
export const zCostDetails = z.object({
    server_tool_cost: z.number().nullish(),
    upstream_inference_completions_cost: z.number(),
    upstream_inference_cost: z.number().nullish(),
    upstream_inference_prompt_cost: z.number()
}).nullable();

/**
 * Custom tool configuration
 */
export const zCustomTool = z.object({
    async: z.boolean().optional(),
    defer_loading: z.boolean().optional(),
    description: z.string().optional(),
    format: z.union([
        z.object({
            type: z.union([
                z.enum(['text']),
                z.string()
            ])
        }),
        z.object({
            definition: z.string(),
            syntax: z.union([
                z.enum(['lark', 'regex']),
                z.string()
            ]),
            type: z.union([
                z.enum(['grammar']),
                z.string()
            ])
        })
    ]).optional(),
    name: z.string(),
    type: z.union([
        z.enum(['custom']),
        z.string()
    ])
});

/**
 * Event emitted when a custom tool call's freeform input is being streamed. Mirrors `response.function_call_arguments.delta` but for `custom` tools whose input is opaque text rather than JSON arguments.
 */
export const zCustomToolCallInputDeltaEvent = zBaseCustomToolCallInputDeltaEvent.and(z.record(z.string(), z.unknown()));

/**
 * Event emitted when a custom tool call's freeform input streaming is complete. Mirrors `response.function_call_arguments.done` but for `custom` tools.
 */
export const zCustomToolCallInputDoneEvent = zBaseCustomToolCallInputDoneEvent.and(z.record(z.string(), z.unknown()));

/**
 * A single Design Arena benchmark entry for a specific arena+category
 */
export const zDaBenchmarkEntry = z.object({
    arena: z.string(),
    category: z.string(),
    elo: z.number(),
    rank: z.int(),
    win_rate: z.number()
});

/**
 * Configuration for the openrouter:datetime server tool
 */
export const zDatetimeServerToolConfig = z.object({
    timezone: z.string().optional()
});

/**
 * OpenRouter built-in server tool: returns the current date and time
 */
export const zDatetimeServerTool = z.object({
    parameters: zDatetimeServerToolConfig.optional(),
    type: z.enum(['openrouter:datetime'])
});

/**
 * Debug event emitted when debug.echo_upstream_body is true. Contains the transformed upstream request body or timing milestones.
 */
export const zDebugEvent = z.object({
    debug: z.object({
        echo_upstream_body: z.record(z.string(), z.unknown()).optional(),
        timings: z.object({
            epoch_ms: z.int(),
            event: z.union([
                z.enum([
                    'adapter_request',
                    'upstream_headers_received',
                    'first_token_received',
                    'upstream_body_ended'
                ]),
                z.string()
            ]),
            start_ms: z.int()
        }).optional()
    }),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.debug']),
        z.string()
    ])
});

export const zDecisionsBoxAnswer = z.object({
    box: z.object({
        bottom: z.number(),
        left: z.number(),
        right: z.number(),
        top: z.number()
    }),
    confidence: z.number().optional(),
    type: z.union([
        z.enum(['box']),
        z.string()
    ])
});

/**
 * Finds one target in an image in `state` and answers with one bounding box (`top`, `bottom`, `left`, `right` as fractions of the image). Served by TypeSafe Jev endpoints only; every other provider rejects a box question with `400` before anything is sent upstream.
 */
export const zDecisionsBoxQuestion = z.object({
    instructions: z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ]),
    type: z.enum(['box'])
});

export const zDecisionsChoiceAnswer = z.object({
    choice: z.string(),
    confidence: z.number().optional(),
    probabilities: z.record(z.string(), z.number()).optional(),
    type: z.union([
        z.enum(['choice']),
        z.string()
    ])
});

export const zDecisionsChoiceQuestion = z.object({
    criteria: z.record(z.string(), z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ]).nullable()),
    instructions: z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ]).nullish(),
    type: z.enum(['choice'])
});

/**
 * An image sent once and referenced by its key in the `assets` map. `data_base64` is the PNG or JPEG file in standard base64 with no `data:` prefix. The multipart `part` field of TypeSafe's API is not accepted.
 */
export const zDecisionsImageAsset = z.strictObject({
    data_base64: z.string().min(1).regex(/^(?:[A-Za-z0-9+\/]{4})*(?:[A-Za-z0-9+\/]{2}==|[A-Za-z0-9+\/]{3}=)?$/),
    format: z.enum([
        'png',
        'jpg',
        'jpeg'
    ]),
    type: z.enum(['image']).optional()
});

export const zDecisionsNoulAnswer = z.object({
    confidence: z.number().optional(),
    noul: z.number(),
    type: z.union([
        z.enum(['noul']),
        z.string()
    ])
});

export const zDecisionsNoulQuestion = z.object({
    criteria: z.object({
        false: z.union([
            z.string(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown())
        ]).nullish(),
        true: z.union([
            z.string(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown())
        ]).nullish()
    }).optional(),
    instructions: z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ]).nullish(),
    type: z.enum(['noul'])
});

/**
 * The provider declined to answer this question; no value or probabilities are returned. Other questions in the same request can still have answers.
 */
export const zDecisionsRefusalAnswer = z.object({
    type: z.union([
        z.enum(['refusal']),
        z.string()
    ])
});

export const zDecisionsScoreAnswer = z.object({
    confidence: z.number().optional(),
    legend: z.record(z.string(), z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ])).optional(),
    probabilities: z.record(z.string(), z.number()).optional(),
    score: z.number(),
    type: z.union([
        z.enum(['score']),
        z.string()
    ])
});

export const zDecisionsScoreQuestion = z.object({
    criteria: z.array(z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ])).min(1),
    instructions: z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ]).nullish(),
    type: z.enum(['score'])
});

/**
 * A web source the provider used for this request. Applies to the whole request, not to a specific answer.
 */
export const zDecisionsUrlCitationAnnotation = z.object({
    type: z.union([
        z.enum(['url_citation']),
        z.string()
    ]),
    url_citation: z.object({
        content: z.string().optional(),
        title: z.string().optional(),
        url: z.string()
    })
});

/**
 * Of `input_tokens`, those the provider served from its prompt cache.
 */
export const zDecisionsUsageInputTokensDetails = z.object({
    cached_tokens: z.int()
});

export const zDecisionsResponse = z.object({
    annotations: z.array(zDecisionsUrlCitationAnnotation).optional(),
    answers: z.record(z.string(), z.discriminatedUnion('type', [
        zDecisionsNoulAnswer.extend({ type: z.literal('noul') }),
        zDecisionsChoiceAnswer.extend({ type: z.literal('choice') }),
        zDecisionsScoreAnswer.extend({ type: z.literal('score') }),
        zDecisionsBoxAnswer.extend({ type: z.literal('box') }),
        zDecisionsRefusalAnswer.extend({ type: z.literal('refusal') })
    ])),
    id: z.string().optional(),
    model: z.string(),
    provider: z.string().optional(),
    usage: z.object({
        cost: z.number().optional(),
        cost_details: zCostDetails.optional(),
        input_tokens: z.int(),
        input_tokens_details: zDecisionsUsageInputTokensDetails.optional(),
        is_byok: z.boolean().optional(),
        output_tokens: z.int()
    })
});

/**
 * Default parameters for this model
 */
export const zDefaultParameters = z.object({
    frequency_penalty: z.number().nullish(),
    presence_penalty: z.number().nullish(),
    repetition_penalty: z.number().nullish(),
    temperature: z.number().nullish(),
    top_k: z.int().nullish(),
    top_p: z.number().nullish()
}).nullable();

/**
 * Deterministic BM25 retrieval over supplied tool definitions.
 */
export const zDeferredBm25Search = z.object({
    max_results: z.int().optional(),
    miss_sources: z.boolean().optional(),
    siblings: z.boolean().optional(),
    spread: z.boolean().optional(),
    type: z.enum(['bm25'])
});

/**
 * Caller-executed search returning existing tool identities under result_key.
 */
export const zDeferredCustomSearch = z.object({
    max_results: z.int().optional(),
    result_key: z.string().min(1),
    tool_id: z.string().min(1),
    type: z.enum(['custom'])
});

/**
 * Versioned safe-regex retrieval over supplied tool definitions.
 */
export const zDeferredRegexSearch = z.object({
    max_results: z.int().optional(),
    miss_sources: z.boolean().optional(),
    siblings: z.boolean().optional(),
    type: z.enum(['regex'])
});

/**
 * Totals across every upstream model call of a deferred-tools run. The native usage fields report only the final call; cost covers every call.
 */
export const zDeferredToolsDetails = z.object({
    completion_tokens: z.int(),
    prompt_tokens: z.int(),
    total_tokens: z.int(),
    turns: z.int().gt(0)
});

/**
 * Router-local regex/BM25 or caller-owned custom search.
 */
export const zDeferredToolsSearchStrategy = z.discriminatedUnion('type', [
    zDeferredRegexSearch.extend({ type: z.literal('regex') }),
    zDeferredBm25Search.extend({ type: z.literal('bm25') }),
    zDeferredCustomSearch.extend({ type: z.literal('custom') })
]);

/**
 * Opt-in versioned router-level deferred-tool protocol. Replay assistant reasoning unchanged on continuation. The portable profile needs the catalog unchanged across a continuation; the universal profile accepts a changed catalog and, with `announce_catalog_changes`, tells the model about it.
 */
export const zDeferredToolsControl = z.object({
    announce_catalog_changes: z.boolean().optional(),
    cascade_mode: z.enum(['keywords', 'native']).optional(),
    hint: z.string().min(1).max(2000).optional(),
    interface: z.enum(['wrappers', 'code_mode']).optional(),
    min_deferred_tools: z.int().optional(),
    profile: z.enum(['portable', 'universal']),
    protocol: z.enum(['v1']),
    scope: z.enum(['all', 'mcp']).optional(),
    search: zDeferredToolsSearchStrategy,
    validation: z.enum(['runtime'])
});

/**
 * **DEPRECATED** Use providers.sort.partition instead. Backwards-compatible alias for providers.sort.partition. Accepts legacy values: "fallback" (maps to "model"), "sort" (maps to "none").
 *
 * @deprecated
 */
export const zDeprecatedRoute = z.enum(['fallback', 'sort']).nullable();

/**
 * Error data for EdgeNetworkTimeoutResponse
 */
export const zEdgeNetworkTimeoutResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Infrastructure Timeout - Provider request timed out at edge network
 */
export const zEdgeNetworkTimeoutResponse = z.object({
    error: zEdgeNetworkTimeoutResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

export const zEndpointInfo = z.object({
    model: z.string(),
    provider: z.string(),
    selected: z.boolean()
});

export const zEndpointStatus = z.union([
    z.union([
        z.literal(0),
        z.literal(-1),
        z.literal(-2),
        z.literal(-3),
        z.literal(-5),
        z.literal(-10)
    ]),
    z.int()
]);

export const zEndpointsMetadata = z.object({
    available: z.array(zEndpointInfo),
    total: z.int()
});

/**
 * A parameter that accepts one of a discrete set of string values.
 */
export const zEnumCapability = z.object({
    type: z.union([
        z.enum(['enum']),
        z.string()
    ]),
    values: z.array(z.string())
});

/**
 * Event emitted when an error occurs during streaming
 */
export const zErrorEvent = zBaseErrorEvent.and(z.record(z.string(), z.unknown()));

/**
 * An image or PDF sent once and referenced by its key in the `assets` map. `data_base64` is the file in standard base64 with no `data:` prefix. Which formats are read is model-specific: a format the model cannot read fails with a 400.
 */
export const zExtractionAsset = z.strictObject({
    data_base64: z.string().min(1).regex(/^(?:[A-Za-z0-9+\/]{4})*(?:[A-Za-z0-9+\/]{2}==|[A-Za-z0-9+\/]{3}=)?$/),
    format: z.enum([
        'png',
        'jpg',
        'jpeg',
        'webp',
        'pdf'
    ]),
    type: z.enum(['image', 'document']).optional()
});

export const zExtractionDateAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.string().optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    span: z.tuple([z.int(), z.int()]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['date']),
        z.string()
    ]),
    value: z.string().nullable()
});

export const zExtractionDateField = z.strictObject({
    instructions: z.string().optional(),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['date']),
    unit: z.string().optional()
});

export const zExtractionDatetimeAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.string().optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    span: z.tuple([z.int(), z.int()]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['datetime']),
        z.string()
    ]),
    value: z.string().nullable()
});

export const zExtractionDatetimeField = z.strictObject({
    instructions: z.string().optional(),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['datetime']),
    unit: z.string().optional()
});

export const zExtractionDurationAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.number().optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    span: z.tuple([z.int(), z.int()]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['duration']),
        z.string()
    ]),
    unit: z.string().optional(),
    value: z.number().nullable()
});

export const zExtractionDurationField = z.strictObject({
    decimals: z.int().gte(0).lte(6).optional(),
    instructions: z.string().optional(),
    integer: z.boolean().optional(),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['duration']),
    unit: z.string().optional()
});

export const zExtractionEstimateAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.union([
        z.number(),
        z.string()
    ]).optional(),
    mean: z.union([
        z.number(),
        z.string()
    ]).optional(),
    median: z.union([
        z.number(),
        z.string()
    ]).optional(),
    p_above: z.number().optional(),
    p_below: z.number().optional(),
    p_null: z.number().optional(),
    p10: z.union([
        z.number(),
        z.string()
    ]).optional(),
    p90: z.union([
        z.number(),
        z.string()
    ]).optional(),
    quantiles: z.array(z.union([z.number(), z.string()])).optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['estimate']),
        z.string()
    ]),
    value: z.union([
        z.number(),
        z.string()
    ]).nullable()
});

export const zExtractionEstimateField = z.strictObject({
    instructions: z.string().optional(),
    max: z.union([
        z.number(),
        z.string()
    ]),
    min: z.union([
        z.number(),
        z.string()
    ]),
    null_threshold: z.number().gte(0).lte(1).optional(),
    scale: z.enum(['linear', 'log']).optional(),
    step: z.union([
        z.number().gt(0),
        z.enum(['month']),
        z.enum(['year'])
    ]).optional(),
    type: z.enum(['estimate']),
    unit: z.string().optional()
});

export const zExtractionForecastField = z.strictObject({
    horizon: z.int().gte(1).lte(64),
    instructions: z.string().optional(),
    interval: z.enum([
        'step',
        'minute',
        'hour',
        'day',
        'week',
        'month',
        'quarter',
        'year'
    ]),
    max: z.union([
        z.number(),
        z.string()
    ]),
    min: z.union([
        z.number(),
        z.string()
    ]),
    null_threshold: z.number().gte(0).lte(1).optional(),
    scale: z.enum(['linear', 'log']).optional(),
    step: z.union([
        z.number().gt(0),
        z.enum(['month']),
        z.enum(['year'])
    ]).optional(),
    type: z.enum(['forecast']),
    unit: z.string().optional()
});

export const zExtractionForecastStep = z.object({
    mean: z.union([
        z.number(),
        z.string()
    ]).optional(),
    median: z.union([
        z.number(),
        z.string()
    ]).optional(),
    p_above: z.number().optional(),
    p_below: z.number().optional(),
    p10: z.union([
        z.number(),
        z.string()
    ]).optional(),
    p90: z.union([
        z.number(),
        z.string()
    ]).optional(),
    quantiles: z.array(z.union([z.number(), z.string()])).optional(),
    value: z.union([
        z.number(),
        z.string()
    ]).nullable()
});

export const zExtractionForecastAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.array(z.union([z.number(), z.string()])).optional(),
    mean: z.array(z.union([z.number(), z.string()])).optional(),
    median: z.array(z.union([z.number(), z.string()])).optional(),
    p_null: z.number().optional(),
    p10: z.array(z.union([z.number(), z.string()])).optional(),
    p90: z.array(z.union([z.number(), z.string()])).optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    spell_confidence: z.number().optional(),
    steps: z.array(zExtractionForecastStep).optional(),
    type: z.union([
        z.enum(['forecast']),
        z.string()
    ]),
    value: z.array(z.union([z.number(), z.string()])).nullable()
});

export const zExtractionListAnswer = z.object({
    confidence: z.number().optional(),
    confidences: z.array(z.number()).optional(),
    guess: z.array(z.union([z.string(), z.number()])).optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    spans: z.array(z.tuple([z.int(), z.int()]).nullable()).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['list']),
        z.string()
    ]),
    value: z.array(z.union([z.string(), z.number()])).nullable()
});

export const zExtractionListField = z.strictObject({
    decimals: z.int().gte(0).lte(6).optional(),
    instructions: z.string().optional(),
    integer: z.boolean().optional(),
    items: z.enum([
        'text',
        'number',
        'date'
    ]),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['list']),
    unit: z.string().optional()
});

export const zExtractionNumberAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.number().optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    span: z.tuple([z.int(), z.int()]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['number']),
        z.string()
    ]),
    value: z.number().nullable()
});

export const zExtractionNumberField = z.strictObject({
    decimals: z.int().gte(0).lte(6).optional(),
    instructions: z.string().optional(),
    integer: z.boolean().optional(),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['number']),
    unit: z.string().optional()
});

export const zExtractionTextAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.string().optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    span: z.tuple([z.int(), z.int()]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['text']),
        z.string()
    ]),
    value: z.string().nullable()
});

export const zExtractionTextField = z.strictObject({
    instructions: z.string().optional(),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['text']),
    unit: z.string().optional()
});

export const zExtractionTimeAnswer = z.object({
    confidence: z.number().optional(),
    guess: z.string().optional(),
    p_null: z.number().optional(),
    source: z.union([
        z.enum([
            'state',
            'image',
            'document'
        ]),
        z.string()
    ]).optional(),
    span: z.tuple([z.int(), z.int()]).optional(),
    spell_confidence: z.number().optional(),
    type: z.union([
        z.enum(['time']),
        z.string()
    ]),
    value: z.string().nullable()
});

export const zExtractionTimeField = z.strictObject({
    instructions: z.string().optional(),
    null_threshold: z.number().gte(0).lte(1).optional(),
    type: z.enum(['time']),
    unit: z.string().optional()
});

export const zExtractionsUsage = z.object({
    cost: z.number().optional(),
    image_tokens: z.int().optional(),
    input_tokens: z.int(),
    output_tokens: z.int(),
    passes: z.int().optional(),
    schema_tokens: z.int().optional(),
    state_tokens: z.int().optional()
});

export const zExtractionsResponse = z.object({
    answers: z.record(z.string(), z.discriminatedUnion('type', [
        zExtractionTextAnswer.extend({ type: z.literal('text') }),
        zExtractionNumberAnswer.extend({ type: z.literal('number') }),
        zExtractionDateAnswer.extend({ type: z.literal('date') }),
        zExtractionTimeAnswer.extend({ type: z.literal('time') }),
        zExtractionDatetimeAnswer.extend({ type: z.literal('datetime') }),
        zExtractionDurationAnswer.extend({ type: z.literal('duration') }),
        zExtractionListAnswer.extend({ type: z.literal('list') }),
        zExtractionEstimateAnswer.extend({ type: z.literal('estimate') }),
        zExtractionForecastAnswer.extend({ type: z.literal('forecast') })
    ])),
    id: z.string().optional(),
    model: z.string(),
    provider: z.string().optional(),
    state_text: z.string().nullish(),
    truncated: z.boolean().optional(),
    usage: zExtractionsUsage
});

export const zFailableToolCallStatus = z.union([
    z.enum([
        'in_progress',
        'completed',
        'incomplete',
        'failed'
    ]),
    z.string()
]);

export const zFileCitation = z.object({
    file_id: z.string(),
    filename: z.string(),
    index: z.int(),
    type: z.union([
        z.enum(['file_citation']),
        z.string()
    ])
});

export const zFilePath = z.object({
    file_id: z.string(),
    index: z.int(),
    type: z.union([
        z.enum(['file_path']),
        z.string()
    ])
});

/**
 * File search tool configuration. `vector_store_ids` names OpenAI vector stores, so it requires BYOK (your own OpenAI key); requests on OpenRouter credits get a 400.
 */
export const zFileSearchServerTool = z.object({
    filters: z.union([
        z.object({
            key: z.string(),
            type: z.union([
                z.enum([
                    'eq',
                    'ne',
                    'gt',
                    'gte',
                    'lt',
                    'lte'
                ]),
                z.string()
            ]),
            value: z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.array(z.union([z.string(), z.number()]))
            ])
        }),
        zCompoundFilter
    ]).nullish(),
    max_num_results: z.int().optional(),
    ranking_options: z.object({
        ranker: z.union([
            z.enum(['auto', 'default-2024-11-15']),
            z.string()
        ]).optional(),
        score_threshold: z.number().optional()
    }).optional(),
    type: z.union([
        z.enum(['file_search']),
        z.string()
    ]),
    vector_store_ids: z.array(z.string())
});

/**
 * Configuration for the openrouter:files server tool
 */
export const zFilesServerToolConfig = z.record(z.string(), z.unknown());

/**
 * OpenRouter built-in server tool: read, write, edit, and list workspace files via the Files API. Requires an authenticated request; files come from the API key's workspace (or the default workspace for keys without one).
 */
export const zFilesServerTool = z.object({
    parameters: zFilesServerToolConfig.optional(),
    type: z.enum(['openrouter:files'])
});

/**
 * Error data for ForbiddenResponse
 */
export const zForbiddenResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Forbidden - Authentication successful but insufficient permissions
 */
export const zForbiddenResponse = z.object({
    error: zForbiddenResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * JSON object response format
 */
export const zFormatJsonObjectConfig = z.object({
    type: z.union([
        z.enum(['json_object']),
        z.string()
    ])
});

/**
 * JSON schema constrained response format
 */
export const zFormatJsonSchemaConfig = z.object({
    description: z.string().optional(),
    name: z.string(),
    schema: z.record(z.string(), z.unknown()),
    strict: z.boolean().nullish(),
    type: z.union([
        z.enum(['json_schema']),
        z.string()
    ])
});

/**
 * Plain text response format
 */
export const zFormatTextConfig = z.object({
    type: z.union([
        z.enum(['text']),
        z.string()
    ])
});

/**
 * Text response format configuration
 */
export const zFormats = z.union([
    zFormatTextConfig,
    zFormatJsonObjectConfig,
    zFormatJsonSchemaConfig
]);

export const zFrameImage = zContentPartImage.and(z.object({
    frame_type: z.enum(['first_frame', 'last_frame'])
}));

/**
 * Event emitted when function call arguments are being streamed
 */
export const zFunctionCallArgsDeltaEvent = zBaseFunctionCallArgsDeltaEvent.and(z.record(z.string(), z.unknown()));

/**
 * Event emitted when function call arguments streaming is complete
 */
export const zFunctionCallArgsDoneEvent = zBaseFunctionCallArgsDoneEvent.and(z.record(z.string(), z.unknown()));

/**
 * Function tool definition
 */
export const zFunctionTool = z.object({
    description: z.string().nullish(),
    name: z.string(),
    parameters: z.record(z.string(), z.unknown()).nullable(),
    strict: z.boolean().nullish(),
    type: z.union([
        z.enum(['function']),
        z.string()
    ])
});

/**
 * Structured analysis produced by the fusion analyst model.
 */
export const zFusionAnalysisResult = z.object({
    blind_spots: z.array(z.string()),
    consensus: z.array(z.string()),
    contradictions: z.array(z.object({
        stances: z.array(z.object({
            model: z.string(),
            stance: z.string()
        })),
        topic: z.string()
    })),
    partial_coverage: z.array(z.object({
        models: z.array(z.string()),
        point: z.string()
    })),
    unique_insights: z.array(z.object({
        insight: z.string(),
        model: z.string()
    }))
});

/**
 * Emitted when the fusion analyst completes with the structured analysis.
 */
export const zFusionCallAnalysisCompletedEvent = z.object({
    analysis: zFusionAnalysisResult,
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.analysis.completed']),
        z.string()
    ])
});

/**
 * Emitted when the fusion analyst starts producing the structured analysis.
 */
export const zFusionCallAnalysisInProgressEvent = z.object({
    analyst_model: z.string(),
    item_id: z.string(),
    judge_model: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.analysis.in_progress']),
        z.string()
    ])
});

/**
 * Emitted when the openrouter:fusion tool call finishes.
 */
export const zFusionCallCompletedEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.completed']),
        z.string()
    ])
});

/**
 * Emitted when an openrouter:fusion tool call begins executing.
 */
export const zFusionCallInProgressEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.in_progress']),
        z.string()
    ])
});

/**
 * Emitted when a fusion analysis-panel model starts.
 */
export const zFusionCallPanelAddedEvent = z.object({
    item_id: z.string(),
    model: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.panel.added']),
        z.string()
    ])
});

/**
 * Emitted when a fusion panel model finishes with its full content.
 */
export const zFusionCallPanelCompletedEvent = z.object({
    content: z.string(),
    item_id: z.string(),
    model: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.panel.completed']),
        z.string()
    ])
});

/**
 * Incremental content token from a fusion panel model.
 */
export const zFusionCallPanelDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    model: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.panel.delta']),
        z.string()
    ])
});

/**
 * Emitted when a fusion panel model fails.
 */
export const zFusionCallPanelFailedEvent = z.object({
    error: z.string(),
    item_id: z.string(),
    model: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    status_code: z.int().optional(),
    type: z.union([
        z.enum(['response.fusion_call.panel.failed']),
        z.string()
    ])
});

/**
 * Incremental reasoning token from a fusion panel model.
 */
export const zFusionCallPanelReasoningDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    model: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.fusion_call.panel.reasoning.delta']),
        z.string()
    ])
});

export const zFusionPlugin = z.object({
    analysis_models: z.array(z.string()).min(1).max(8).optional(),
    enabled: z.boolean().optional(),
    id: z.enum(['fusion']),
    max_tool_calls: z.int().gte(1).lte(16).optional(),
    model: z.string().optional(),
    preset: z.enum([
        'general-high',
        'general-budget',
        'general-fast'
    ]).optional(),
    tools: z.array(z.object({
        parameters: z.record(z.string(), z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.array(z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.null()
            ])),
            z.record(z.string(), z.union([
                z.string(),
                z.number(),
                z.boolean()
            ]).nullable())
        ]).nullable()).optional(),
        type: z.string()
    })).max(8).optional()
});

/**
 * Configuration for the openrouter:fusion server tool.
 */
export const zFusionServerToolConfig = z.object({
    analysis_models: z.array(z.string()).min(1).max(8).optional(),
    cache_control: zAnthropicCacheControlDirective.optional(),
    max_completion_tokens: z.int().optional(),
    max_tool_calls: z.int().gte(1).lte(16).optional(),
    model: z.string().optional(),
    reasoning: z.object({
        effort: z.enum([
            'max',
            'xhigh',
            'high',
            'medium',
            'low',
            'minimal',
            'none'
        ]).optional(),
        max_tokens: z.int().optional()
    }).optional(),
    temperature: z.number().optional(),
    tools: z.array(z.object({
        parameters: z.record(z.string(), z.unknown()).optional(),
        type: z.string()
    })).max(8).optional()
});

/**
 * OpenRouter built-in server tool: fans out the user prompt to a panel of analysis models, then asks an analyst model to summarize their collective output as structured JSON the outer model can synthesize from.
 */
export const zFusionServerToolOpenRouter = z.object({
    parameters: zFusionServerToolConfig.optional(),
    type: z.enum(['openrouter:fusion'])
});

/**
 * A web page retrieved via web search during a fusion run.
 */
export const zFusionSource = z.object({
    title: z.string(),
    url: z.string()
});

/**
 * Error data for GatewayTimeoutResponse
 */
export const zGatewayTimeoutResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Gateway Timeout - Provider did not respond before the upstream deadline
 */
export const zGatewayTimeoutResponse = z.object({
    error: zGatewayTimeoutResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * A single failed upstream attempt recorded for the generation
 */
export const zGenerationContentErrorAttempt = z.object({
    code: z.int(),
    message: z.string(),
    provider_name: z.string().nullable(),
    raw: z.string().nullable()
});

/**
 * The stored failure for this generation, or null when it succeeded
 */
export const zGenerationContentError = z.object({
    message: z.string().nullable(),
    previous_errors: z.array(zGenerationContentErrorAttempt),
    provider_name: z.string().nullable(),
    raw: z.string().nullable(),
    status: z.int().nullable()
}).nullable();

/**
 * Stored prompt and completion content, plus the failure error when one was stored
 */
export const zGenerationContentData = z.object({
    error: zGenerationContentError,
    input: z.union([
        z.object({
            prompt: z.string()
        }),
        z.object({
            messages: z.array(z.unknown())
        })
    ]),
    output: z.object({
        completion: z.string().nullable(),
        reasoning: z.string().nullable()
    })
});

/**
 * Stored prompt and completion content for a generation
 */
export const zGenerationContentResponse = z.object({
    data: zGenerationContentData
});

/**
 * Error data for GoneResponse
 */
export const zGoneResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Gone - Endpoint has been permanently removed or deprecated
 */
export const zGoneResponse = z.object({
    error: zGoneResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Provider-specific image configuration options. Keys and values vary by model/provider. See https://openrouter.ai/docs/guides/overview/multimodal/image-generation for more details.
 */
export const zImageConfig = z.record(z.string(), z.union([
    z.string(),
    z.number(),
    z.array(z.unknown())
]));

/**
 * Emitted when a partial image becomes available during streaming generation
 */
export const zImageGenPartialImageEvent = z.object({
    b64_json: z.string(),
    partial_image_index: z.int(),
    type: z.union([
        z.enum(['image_generation.partial_image']),
        z.string()
    ])
});

/**
 * Emitted when streaming generation fails after the SSE response starts
 */
export const zImageGenStreamErrorEvent = z.object({
    error: z.object({
        code: z.string().nullish(),
        message: z.string(),
        param: z.string().nullish(),
        type: z.string().nullish()
    }),
    type: z.union([
        z.enum(['error']),
        z.string()
    ])
});

/**
 * Emitted when a text chunk becomes available during streaming generation of text-based formats (e.g. SVG)
 */
export const zImageGenTextChunkEvent = z.object({
    phase: z.union([
        z.enum([
            'content',
            'reasoning',
            'draft'
        ]),
        z.string()
    ]),
    text: z.string(),
    type: z.union([
        z.enum(['image_generation.text_chunk']),
        z.string()
    ])
});

/**
 * Where a layer sits on the base image
 */
export const zImageGenerationLayerBoundingBox = z.object({
    absolute: z.tuple([
        z.int(),
        z.int(),
        z.int(),
        z.int()
    ]),
    normalized: z.tuple([
        z.int(),
        z.int(),
        z.int(),
        z.int()
    ])
});

/**
 * A run of text that shares one style
 */
export const zImageGenerationLayerTextRun = z.object({
    style: z.record(z.string(), z.union([
        z.string(),
        z.boolean(),
        z.number()
    ])).optional(),
    text: z.string()
});

/**
 * Text found in the layer, present when the provider ran text recognition
 */
export const zImageGenerationLayerTextRecognition = z.object({
    lines: z.array(z.object({
        bounding_box: zImageGenerationLayerBoundingBox.optional(),
        runs: z.array(zImageGenerationLayerTextRun)
    })).optional(),
    text: z.string()
});

/**
 * Layer metadata, present when the request asked the provider to split the image into layers (Seedream: `provider.options.seed.layer_decomposition: true` with the required `layer_decomposition_options.max_images`, 2 to 16). Decomposition requires `n` to be 1 or omitted; the response returns up to `max_images` images (the base image plus its layers).
 */
export const zImageGenerationLayer = z.object({
    background: z.union([
        z.enum(['opaque', 'transparent']),
        z.string()
    ]).optional(),
    bounding_box: zImageGenerationLayerBoundingBox.optional(),
    description: z.string().optional(),
    name: z.string().optional(),
    text_recognition: zImageGenerationLayerTextRecognition.optional(),
    z_index: z.int()
});

/**
 * Image generation tool configuration
 */
export const zImageGenerationServerTool = z.object({
    background: z.union([
        z.enum([
            'transparent',
            'opaque',
            'auto'
        ]),
        z.string()
    ]).optional(),
    input_fidelity: z.union([
        z.enum(['high', 'low']),
        z.string()
    ]).nullish(),
    input_image_mask: z.object({
        file_id: z.string().optional(),
        image_url: z.string().optional()
    }).optional(),
    model: z.string().optional(),
    moderation: z.union([
        z.enum(['auto', 'low']),
        z.string()
    ]).optional(),
    output_compression: z.int().optional(),
    output_format: z.union([
        z.enum([
            'png',
            'webp',
            'jpeg'
        ]),
        z.string()
    ]).optional(),
    partial_images: z.int().optional(),
    quality: z.union([
        z.enum([
            'low',
            'medium',
            'high',
            'auto'
        ]),
        z.string()
    ]).optional(),
    size: z.string().optional(),
    type: z.union([
        z.enum(['image_generation']),
        z.string()
    ])
});

/**
 * Configuration for the openrouter:image_generation server tool. Accepts all image_config params (aspect_ratio, quality, size, background, output_format, output_compression, moderation, etc.) plus a model field.
 */
export const zImageGenerationServerToolConfig = z.object({
    model: z.string().optional()
});

/**
 * OpenRouter built-in server tool: generates images from text prompts using an image generation model
 */
export const zImageGenerationServerToolOpenRouter = z.object({
    parameters: zImageGenerationServerToolConfig.optional(),
    type: z.enum(['openrouter:image_generation'])
});

export const zImageGenerationStatus = z.union([
    z.enum([
        'in_progress',
        'completed',
        'generating',
        'failed'
    ]),
    z.string()
]);

/**
 * Token and cost usage for the image generation request, when available
 */
export const zImageGenerationUsage = z.object({
    cache_creation: zAnthropicCacheCreation.optional(),
    completion_tokens: z.int(),
    completion_tokens_details: z.object({
        audio_tokens: z.int().nullish(),
        image_tokens: z.int().nullish(),
        reasoning_tokens: z.int().nullish()
    }).nullish(),
    cost: z.number().nullish(),
    cost_details: zCostDetails.optional(),
    is_byok: z.boolean().optional(),
    iterations: z.array(zAnthropicUsageIteration).nullish(),
    prompt_tokens: z.int(),
    prompt_tokens_details: z.object({
        audio_tokens: z.int().nullish(),
        cache_write_tokens: z.int().nullish(),
        cached_tokens: z.int().nullish(),
        file_tokens: z.int().nullish(),
        video_tokens: z.int().nullish()
    }).nullish(),
    server_tool_use: z.object({
        tool_calls_executed: z.int().nullish(),
        tool_calls_requested: z.int().nullish(),
        web_search_requests: z.int().nullish()
    }).nullish(),
    service_tier: z.string().nullish(),
    speed: zAnthropicSpeed.optional(),
    total_tokens: z.int()
});

/**
 * Emitted when generation completes and the final image is available
 */
export const zImageGenCompletedEvent = z.object({
    b64_json: z.string(),
    created: z.int(),
    media_type: z.string().optional(),
    type: z.union([
        z.enum(['image_generation.completed']),
        z.string()
    ]),
    usage: zImageGenerationUsage.optional()
});

/**
 * An asynchronous image generation job
 */
export const zImageGenerationJobResponse = z.object({
    error: z.string().optional(),
    expires_at: z.int().optional(),
    generation_id: z.string().optional(),
    id: z.string(),
    polling_url: z.string(),
    status: z.union([
        z.enum([
            'pending',
            'in_progress',
            'completed',
            'failed'
        ]),
        z.string()
    ]),
    urls: z.array(z.string()).optional(),
    usage: zImageGenerationUsage.optional()
});

/**
 * Image generation response
 */
export const zImageGenerationResponse = z.object({
    created: z.int(),
    data: z.array(z.object({
        b64_json: z.string().optional(),
        layer: zImageGenerationLayer.optional(),
        media_type: z.string().optional(),
        url: z.string().optional()
    })),
    expires_at: z.int().optional(),
    usage: zImageGenerationUsage.optional()
});

export const zImageInputModality = z.union([
    z.enum([
        'text',
        'image',
        'file',
        'audio',
        'video'
    ]),
    z.string()
]);

export const zImageOutputModality = z.union([
    z.enum([
        'text',
        'image',
        'embeddings',
        'audio',
        'video',
        'rerank',
        'decisions',
        'speech',
        'transcription'
    ]),
    z.string()
]);

export const zImageModelArchitecture = z.object({
    input_modalities: z.array(zImageInputModality),
    output_modalities: z.array(zImageOutputModality)
});

export const zImageStreamingResponse = z.object({
    data: z.union([
        zImageGenPartialImageEvent,
        zImageGenTextChunkEvent,
        zImageGenCompletedEvent,
        zImageGenStreamErrorEvent
    ])
});

export const zIncompleteDetails = z.object({
    reason: z.union([
        z.enum(['max_output_tokens', 'content_filter']),
        z.string()
    ]).optional()
}).nullable();

/**
 * Audio input content item
 */
export const zInputAudio = z.object({
    input_audio: z.object({
        data: z.string(),
        format: z.union([
            z.enum(['mp3', 'wav']),
            z.string()
        ])
    }),
    type: z.union([
        z.enum(['input_audio']),
        z.string()
    ])
});

/**
 * File input content item
 */
export const zInputFile = z.object({
    file_data: z.string().optional(),
    file_id: z.string().nullish(),
    file_url: z.string().optional(),
    filename: z.string().optional(),
    type: z.union([
        z.enum(['input_file']),
        z.string()
    ])
});

/**
 * Image input content item. Provide either an image_url (a URL or a base64 data URL) or the file_id of an uploaded image.
 */
export const zInputImage = z.object({
    detail: z.union([
        z.enum([
            'auto',
            'high',
            'low',
            'original'
        ]),
        z.string()
    ]),
    file_id: z.string().nullish(),
    image_url: z.string().nullish(),
    type: z.union([
        z.enum(['input_image']),
        z.string()
    ])
});

export const zInputModality = z.union([
    z.enum([
        'text',
        'image',
        'file',
        'audio',
        'video'
    ]),
    z.string()
]);

/**
 * A reference asset used to guide video generation. Image references are the most widely supported; audio and video references are only accepted by providers that advertise those input modalities (including BytePlus Seedance generation 2 and newer).
 */
export const zInputReference = z.discriminatedUnion('type', [
    zContentPartImage.extend({ type: z.literal('image_url') }),
    zContentPartAudio.extend({ type: z.literal('audio_url') }),
    zContentPartVideo.extend({ type: z.literal('video_url') })
]);

/**
 * Video input content item
 */
export const zInputVideo = z.object({
    processing: z.enum(['agentic', 'static']).optional(),
    type: z.enum(['input_video']),
    video_url: z.string()
});

/**
 * Instruction format type
 */
export const zInstructType = z.union([
    z.enum([
        'none',
        'airoboros',
        'alpaca',
        'alpaca-modif',
        'chatml',
        'claude',
        'code-llama',
        'gemma',
        'llama2',
        'llama3',
        'mistral',
        'nemotron',
        'neural',
        'openchat',
        'phi3',
        'rwkv',
        'vicuna',
        'zephyr',
        'deepseek-r1',
        'deepseek-v3.1',
        'qwq',
        'qwen3'
    ]),
    z.string()
]).nullable();

/**
 * Error data for InternalServerResponse
 */
export const zInternalServerResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Internal Server Error - Unexpected server error
 */
export const zInternalServerResponse = z.object({
    error: zInternalServerResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * A reference to a previous response item by ID
 */
export const zItemReferenceItem = z.object({
    id: z.string(),
    type: z.enum(['item_reference'])
});

export const zJevRouterPlugin = z.strictObject({
    allowed_models: z.array(z.string().max(1024)).max(1024).optional(),
    cost_tier: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
    excluded_models: z.array(z.string().max(1024)).max(1024).optional(),
    id: z.enum(['jev-router']),
    models: z.array(z.string().max(1024)).max(1024).optional()
});

/**
 * Video input object
 */
export const zLegacyChatContentVideoInput = z.object({
    processing: z.union([
        z.enum(['agentic', 'static']),
        z.string()
    ]).optional(),
    url: z.string()
});

/**
 * Video input content part (legacy format - deprecated)
 *
 * @deprecated
 */
export const zLegacyChatContentVideo = z.object({
    type: z.union([
        z.enum(['input_video']),
        z.string()
    ]),
    video_url: zLegacyChatContentVideoInput
});

/**
 * Request for approval to execute an MCP tool
 */
export const zMcpApprovalRequestItem = z.object({
    arguments: z.string(),
    id: z.string(),
    name: z.string(),
    server_label: z.string(),
    type: z.union([
        z.enum(['mcp_approval_request']),
        z.string()
    ])
});

/**
 * User response to an MCP tool approval request
 */
export const zMcpApprovalResponseItem = z.object({
    approval_request_id: z.string(),
    approve: z.boolean(),
    id: z.string().nullish(),
    reason: z.string().nullish(),
    type: z.enum(['mcp_approval_response'])
});

/**
 * A partial update to the JSON-encoded arguments of an MCP tool call.
 */
export const zMcpCallArgumentsDeltaEvent = z.object({
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_call_arguments.delta']),
        z.string()
    ])
});

/**
 * Emitted when the JSON-encoded arguments of an MCP tool call are finalized.
 */
export const zMcpCallArgumentsDoneEvent = z.object({
    arguments: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_call_arguments.done']),
        z.string()
    ])
});

/**
 * Emitted when an MCP tool call completes successfully.
 */
export const zMcpCallCompletedEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_call.completed']),
        z.string()
    ])
});

/**
 * Emitted when an MCP tool call fails.
 */
export const zMcpCallFailedEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_call.failed']),
        z.string()
    ])
});

/**
 * Emitted when an MCP tool call begins executing.
 */
export const zMcpCallInProgressEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_call.in_progress']),
        z.string()
    ])
});

/**
 * The MCP server request failed at the HTTP layer
 */
export const zMcpHttpError = z.object({
    code: z.int(),
    message: z.string(),
    type: z.union([
        z.enum(['http_error']),
        z.string()
    ])
});

/**
 * Emitted when tool discovery against an MCP server succeeds.
 */
export const zMcpListToolsCompletedEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_list_tools.completed']),
        z.string()
    ])
});

/**
 * Emitted when tool discovery against an MCP server fails.
 */
export const zMcpListToolsFailedEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_list_tools.failed']),
        z.string()
    ])
});

/**
 * Emitted when tool discovery against an MCP server begins.
 */
export const zMcpListToolsInProgressEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.mcp_list_tools.in_progress']),
        z.string()
    ])
});

/**
 * List of available MCP tools from a server
 */
export const zMcpListToolsItem = z.object({
    error: z.string().nullish(),
    id: z.string(),
    server_label: z.string(),
    tools: z.array(z.object({
        annotations: z.unknown().optional(),
        description: z.string().nullish(),
        input_schema: z.record(z.string(), z.unknown()),
        name: z.string()
    })),
    type: z.union([
        z.enum(['mcp_list_tools']),
        z.string()
    ])
});

/**
 * The MCP server returned a protocol-level error
 */
export const zMcpProtocolError = z.object({
    code: z.int(),
    message: z.string(),
    type: z.union([
        z.enum(['mcp_protocol_error']),
        z.string()
    ])
});

/**
 * MCP (Model Context Protocol) tool configuration
 */
export const zMcpServerTool = z.object({
    allowed_tools: z.union([
        z.array(z.string()),
        z.object({
            read_only: z.boolean().optional(),
            tool_names: z.array(z.string()).optional()
        })
    ]).nullish(),
    authorization: z.string().optional(),
    connection_id: z.string().nullish(),
    connector_id: z.string().optional(),
    headers: z.record(z.string(), z.string()).nullish(),
    require_approval: z.union([
        z.object({
            always: z.object({
                read_only: z.boolean().optional(),
                tool_names: z.array(z.string()).optional()
            }).optional(),
            never: z.object({
                read_only: z.boolean().optional(),
                tool_names: z.array(z.string()).optional()
            }).optional()
        }),
        z.union([
            z.enum(['always']),
            z.string()
        ]),
        z.union([
            z.enum(['never']),
            z.string()
        ])
    ]).nullish(),
    server_description: z.string().optional(),
    server_label: z.string(),
    server_url: z.string().optional(),
    type: z.union([
        z.enum(['mcp']),
        z.string()
    ])
});

/**
 * Configuration for a remote MCP server tool.
 */
export const zMcpServerToolParameters = z.object({
    allowed_tools: z.union([
        z.array(z.string()),
        z.object({
            read_only: z.boolean().optional(),
            tool_names: z.array(z.string()).optional()
        })
    ]).nullish(),
    authorization: z.string().optional(),
    connection_id: z.string().nullish(),
    connector_id: z.string().optional(),
    headers: z.record(z.string(), z.string()).nullish(),
    require_approval: z.union([
        z.object({
            always: z.object({
                read_only: z.boolean().optional(),
                tool_names: z.array(z.string()).optional()
            }).optional(),
            never: z.object({
                read_only: z.boolean().optional(),
                tool_names: z.array(z.string()).optional()
            }).optional()
        }),
        z.enum(['always']),
        z.enum(['never'])
    ]).nullish(),
    server_description: z.string().optional(),
    server_label: z.string(),
    server_url: z.string().optional()
});

/**
 * OpenRouter built-in server tool: connects the model to a remote MCP server and runs its tools during the response
 */
export const zMcpServerToolOpenRouter = z.object({
    parameters: zMcpServerToolParameters,
    type: z.enum(['openrouter:mcp'])
});

/**
 * The MCP tool ran but reported a failure
 */
export const zMcpToolExecutionError = z.object({
    content: z.unknown().optional(),
    type: z.union([
        z.enum(['mcp_tool_execution_error']),
        z.string()
    ])
});

/**
 * Error from an MCP tool call, either a plain message or a structured error
 */
export const zMcpToolCallError = z.union([
    z.string(),
    zMcpProtocolError,
    zMcpToolExecutionError,
    zMcpHttpError
]).nullable();

/**
 * An MCP tool call with its output or error
 */
export const zMcpCallItem = z.object({
    approval_request_id: z.string().nullish(),
    arguments: z.string(),
    error: zMcpToolCallError.optional(),
    id: z.string(),
    name: z.string(),
    output: z.string().nullish(),
    server_label: z.string(),
    status: z.union([
        z.enum([
            'in_progress',
            'completed',
            'incomplete',
            'calling',
            'failed'
        ]),
        z.string()
    ]).optional(),
    type: z.union([
        z.enum(['mcp_call']),
        z.string()
    ])
});

/**
 * Advisor tool result from a prior assistant turn, replayed back to the model on the next turn. Mirrors the block Anthropic returns in assistant content when the `advisor_20260301` tool runs.
 */
export const zMessagesAdvisorToolResultBlock = z.object({
    content: z.record(z.string(), z.unknown()),
    tool_use_id: z.string(),
    type: z.enum(['advisor_tool_result'])
});

/**
 * Output of a sandbox-executed `openrouter:bash` call from a prior assistant turn. Accepted on replay and dropped before the provider request — Anthropic has no equivalent block.
 */
export const zMessagesBashToolResultBlock = z.object({
    container_id: z.string().optional(),
    content: z.record(z.string(), z.unknown()),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.enum(['container_file_citation'])
    })).optional(),
    tool_use_id: z.string(),
    type: z.enum(['openrouter_bash_tool_result'])
});

/**
 * Event sent when content is added to a content block
 */
export const zMessagesContentBlockDeltaEvent = z.object({
    delta: z.union([
        z.object({
            text: z.string(),
            type: z.union([
                z.enum(['text_delta']),
                z.string()
            ])
        }),
        z.object({
            partial_json: z.string(),
            type: z.union([
                z.enum(['input_json_delta']),
                z.string()
            ])
        }),
        z.object({
            thinking: z.string(),
            type: z.union([
                z.enum(['thinking_delta']),
                z.string()
            ])
        }),
        z.object({
            signature: z.string(),
            type: z.union([
                z.enum(['signature_delta']),
                z.string()
            ])
        }),
        z.object({
            citation: z.discriminatedUnion('type', [
                zAnthropicCitationCharLocation.extend({ type: z.literal('char_location') }),
                zAnthropicCitationPageLocation.extend({ type: z.literal('page_location') }),
                zAnthropicCitationContentBlockLocation.extend({ type: z.literal('content_block_location') }),
                zAnthropicCitationWebSearchResultLocation.extend({ type: z.literal('web_search_result_location') }),
                zAnthropicCitationSearchResultLocation.extend({ type: z.literal('search_result_location') })
            ]),
            type: z.union([
                z.enum(['citations_delta']),
                z.string()
            ])
        }),
        z.object({
            content: z.string().nullable(),
            encrypted_content: z.string().nullish(),
            type: z.union([
                z.enum(['compaction_delta']),
                z.string()
            ])
        })
    ]),
    index: z.int(),
    type: z.union([
        z.enum(['content_block_delta']),
        z.string()
    ])
});

/**
 * Event sent when a content block is complete
 */
export const zMessagesContentBlockStopEvent = z.object({
    index: z.int(),
    type: z.union([
        z.enum(['content_block_stop']),
        z.string()
    ])
});

/**
 * Fallback model to try when the primary model fails or refuses. Only the `model` field is supported; per-attempt overrides are rejected.
 */
export const zMessagesFallbackParam = z.object({
    model: z.string()
});

/**
 * A remote MCP server whose tools the model can call. OpenRouter connects to it and runs the calls.
 */
export const zMessagesMcpServer = z.object({
    authorization_token: z.string().nullish(),
    connection_id: z.string().nullish(),
    name: z.string(),
    tool_configuration: z.object({
        allowed_tools: z.array(z.string()).nullish(),
        enabled: z.boolean().nullish()
    }).nullish(),
    type: z.enum(['url']),
    url: z.string().optional()
});

/**
 * MCP tool result block paired with a prior `mcp_tool_use` block for replay.
 */
export const zMessagesMcpToolResultBlock = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    content: z.union([
        z.string(),
        z.array(zAnthropicTextBlockParam)
    ]).optional(),
    is_error: z.boolean().optional(),
    tool_use_id: z.string(),
    type: z.enum(['mcp_tool_result'])
});

/**
 * MCP tool call emitted by an upstream Anthropic assistant turn for replay.
 */
export const zMessagesMcpToolUseBlock = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    id: z.string(),
    input: z.unknown().optional(),
    name: z.string(),
    server_name: z.string(),
    type: z.enum(['mcp_tool_use'])
});

/**
 * Configuration for controlling output behavior. Supports the effort parameter and structured output format.
 */
export const zMessagesOutputConfig = z.object({
    effort: z.enum([
        'low',
        'medium',
        'high',
        'xhigh',
        'max'
    ]).nullish(),
    format: z.object({
        schema: z.record(z.string(), z.unknown()),
        type: z.enum(['json_schema'])
    }).nullish(),
    task_budget: z.object({
        remaining: z.int().gte(0).nullish(),
        total: z.int().gte(20000),
        type: z.enum(['tokens'])
    }).nullish()
});

/**
 * Keep-alive ping event
 */
export const zMessagesPingEvent = z.object({
    type: z.union([
        z.enum(['ping']),
        z.string()
    ])
});

/**
 * Output of an `openrouter:shell` call from a prior assistant turn. Accepted on replay and dropped before the provider request — Anthropic has no equivalent block.
 */
export const zMessagesShellToolResultBlock = z.object({
    container_id: z.string().optional(),
    content: z.record(z.string(), z.unknown()),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.enum(['container_file_citation'])
    })).optional(),
    tool_use_id: z.string(),
    type: z.enum(['openrouter_shell_tool_result'])
});

/**
 * Adds a tool mid-conversation without invalidating the prompt cache: either a previously deferred tool (declared in `tools` with `defer_loading: true`, referenced by name) or a full inline `tool_definition`. Only valid in `role: "system"` messages. Not supported on Claude Sonnet 5 or models older than Claude Opus 4.8.
 */
export const zMessagesToolAdditionBlock = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    tool: z.union([
        z.object({
            name: z.string(),
            type: z.enum(['tool_reference'])
        }),
        z.object({
            name: z.string(),
            server_name: z.string(),
            type: z.enum(['mcp_tool_reference'])
        }),
        z.object({
            server_name: z.string(),
            type: z.enum(['mcp_toolset_reference'])
        }),
        z.object({
            definition: zAnthropicToolUnion,
            type: z.enum(['tool_definition'])
        })
    ]),
    type: z.enum(['tool_addition'])
});

/**
 * Removes a tool from the conversation mid-conversation without invalidating the prompt cache. Only valid in `role: "system"` messages. Not supported on Claude Sonnet 5 or models older than Claude Opus 4.8.
 */
export const zMessagesToolRemovalBlock = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    tool: z.union([
        z.object({
            name: z.string(),
            type: z.enum(['tool_reference'])
        }),
        z.object({
            name: z.string(),
            server_name: z.string(),
            type: z.enum(['mcp_tool_reference'])
        }),
        z.object({
            server_name: z.string(),
            type: z.enum(['mcp_toolset_reference'])
        })
    ]),
    type: z.enum(['tool_removal'])
});

/**
 * The name of one tool a tool search found.
 */
export const zMessagesToolSearchToolReference = z.object({
    tool_name: z.string(),
    type: z.enum(['tool_reference'])
});

/**
 * Why a tool search returned no result.
 */
export const zMessagesToolSearchToolResultErrorCode = z.enum([
    'invalid_tool_input',
    'unavailable',
    'too_many_requests',
    'execution_time_exceeded'
]);

/**
 * A tool search that returned an error in place of tools.
 */
export const zMessagesToolSearchToolResultError = z.object({
    error_code: zMessagesToolSearchToolResultErrorCode,
    error_message: z.string().nullish(),
    type: z.enum(['tool_search_tool_result_error'])
});

/**
 * The tools a tool search found, by name, in match order.
 */
export const zMessagesToolSearchToolSearchResult = z.object({
    tool_references: z.array(zMessagesToolSearchToolReference),
    type: z.enum(['tool_search_tool_search_result'])
});

/**
 * What a tool search returned: the tools it found, or an error.
 */
export const zMessagesToolSearchToolResultContent = z.discriminatedUnion('type', [
    zMessagesToolSearchToolResultError.extend({ type: z.literal('tool_search_tool_result_error') }),
    zMessagesToolSearchToolSearchResult.extend({ type: z.literal('tool_search_tool_search_result') })
]);

/**
 * Tool search result from a prior assistant turn, returned beside the `server_tool_use` it answers.
 */
export const zMessagesToolSearchToolResultBlock = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    content: zMessagesToolSearchToolResultContent,
    tool_use_id: z.string(),
    type: z.enum(['tool_search_tool_result'])
});

/**
 * Opt-in level for surfacing routing metadata on the response under `openrouter_metadata`.
 */
export const zMetadataLevel = z.enum(['disabled', 'enabled']);

/**
 * Concrete model targeted by this tilde-latest alias, when applicable
 */
export const zModelAliasTarget = z.object({
    name: z.string(),
    slug: z.string()
});

/**
 * Third-party benchmark rankings for this model. Omitted when no benchmark data is available.
 */
export const zModelBenchmarks = z.object({
    artificial_analysis: zAaBenchmarkEntry.optional(),
    design_arena: z.array(zDaBenchmarkEntry)
});

/**
 * Tokenizer type used by the model
 */
export const zModelGroup = z.union([
    z.enum([
        'Router',
        'Media',
        'Other',
        'GPT',
        'Claude',
        'Gemini',
        'Gemma',
        'Grok',
        'Cohere',
        'Nova',
        'Qwen',
        'Yi',
        'DeepSeek',
        'Mistral',
        'Llama2',
        'Llama3',
        'Llama4',
        'PaLM',
        'RWKV',
        'Qwen3'
    ]),
    z.string()
]);

/**
 * Related API endpoints and resources for this model.
 */
export const zModelLinks = z.object({
    details: z.string()
});

/**
 * Model to use for completion
 */
export const zModelName = z.string();

/**
 * Models to use for completion
 */
export const zChatModelNames = z.array(zModelName);

export const zModerationPlugin = z.object({
    id: z.enum(['moderation'])
});

export const zMultimodalMedia = z.object({
    data: z.string(),
    format: z.string().optional()
});

export const zContentPartInputAudio = z.object({
    input_audio: zMultimodalMedia,
    type: z.enum(['input_audio'])
});

export const zContentPartInputFile = z.object({
    input_file: zMultimodalMedia,
    type: z.enum(['input_file'])
});

export const zContentPartInputVideo = z.object({
    input_video: zMultimodalMedia,
    type: z.enum(['input_video'])
});

/**
 * A function tool grouped inside a namespace tool
 */
export const zNamespaceFunctionTool = z.object({
    allowed_callers: z.array(z.union([z.enum(['direct', 'programmatic']), z.string()])).nullish(),
    async: z.boolean().optional(),
    defer_loading: z.boolean().optional(),
    description: z.string().nullish(),
    name: z.string(),
    output_schema: z.record(z.string(), z.unknown()).nullish(),
    parameters: z.record(z.string(), z.unknown()).nullish(),
    strict: z.boolean().nullish(),
    type: z.union([
        z.enum(['function']),
        z.string()
    ])
});

/**
 * Groups function/custom tools under a shared namespace
 */
export const zNamespaceTool = z.object({
    description: z.string(),
    name: z.string(),
    tools: z.array(z.union([zNamespaceFunctionTool, zCustomTool])),
    type: z.union([
        z.enum(['namespace']),
        z.string()
    ])
});

export const zNativeTools = z.object({
    type: z.string()
});

/**
 * Error data for NotFoundResponse
 */
export const zNotFoundResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Not Found - Resource does not exist
 */
export const zNotFoundResponse = z.object({
    error: zNotFoundResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Output of an `openrouter:bash` call executed in the OpenRouter sandbox (`engine: 'openrouter'`)
 */
export const zOrAnthropicBashToolResult = z.object({
    container_id: z.string().optional(),
    content: z.record(z.string(), z.unknown()),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.union([
            z.enum(['container_file_citation']),
            z.string()
        ])
    })).optional(),
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['openrouter_bash_tool_result']),
        z.string()
    ])
});

export const zOrAnthropicNullableCaller = z.discriminatedUnion('type', [
    zAnthropicDirectCaller.extend({ type: z.literal('direct') }),
    zAnthropicCodeExecution20250825Caller.extend({ type: z.literal('code_execution_20250825') }),
    zAnthropicCodeExecution20260120Caller.extend({ type: z.literal('code_execution_20260120') })
]).nullable();

export const zOrAnthropicServerToolUsage = z.object({
    tool_calls_executed: z.int().optional(),
    tool_calls_requested: z.int().optional(),
    web_fetch_requests: z.int(),
    web_search_requests: z.int()
}).nullable();

export const zOrAnthropicServerToolUseBlock = z.object({
    caller: zOrAnthropicNullableCaller.optional(),
    id: z.string(),
    input: z.unknown().optional(),
    name: z.string(),
    type: z.union([
        z.enum(['server_tool_use']),
        z.string()
    ])
});

/**
 * Output of an `openrouter:shell` call executed in the OpenRouter sandbox
 */
export const zOrAnthropicShellToolResult = z.object({
    container_id: z.string().optional(),
    content: z.record(z.string(), z.unknown()),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.union([
            z.enum(['container_file_citation']),
            z.string()
        ])
    })).optional(),
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['openrouter_shell_tool_result']),
        z.string()
    ])
});

export const zOrAnthropicStopReason = z.union([
    z.enum([
        'end_turn',
        'max_tokens',
        'model_context_window_exceeded',
        'stop_sequence',
        'tool_use',
        'pause_turn',
        'refusal',
        'compaction'
    ]),
    z.string()
]).nullable();

/**
 * Event sent when the message metadata changes (e.g., stop_reason)
 */
export const zMessagesDeltaEvent = z.object({
    delta: z.object({
        container: zAnthropicContainer,
        safeguard_results: z.array(zAnthropicSafeguardResult).nullish(),
        stop_details: zAnthropicRefusalStopDetails,
        stop_reason: zOrAnthropicStopReason,
        stop_sequence: z.string().nullable()
    }),
    type: z.union([
        z.enum(['message_delta']),
        z.string()
    ]),
    usage: z.object({
        cache_creation: zAnthropicCacheCreation.optional(),
        cache_creation_input_tokens: z.int().nullable(),
        cache_read_input_tokens: z.int().nullable(),
        input_tokens: z.int().nullable(),
        iterations: z.array(zAnthropicUsageIteration).optional(),
        output_tokens: z.int(),
        output_tokens_details: zAnthropicOutputTokensDetails,
        server_tool_use: zOrAnthropicServerToolUsage
    })
});

/**
 * Router-owned deferred discovery result containing original selected tool definitions.
 */
export const zOrAnthropicToolSearchResult = z.object({
    content: z.record(z.string(), z.unknown()),
    tool_use_id: z.string(),
    type: z.union([
        z.enum(['openrouter_tool_search_result']),
        z.string()
    ])
});

/**
 * Event sent when a new content block starts
 */
export const zMessagesContentBlockStartEvent = z.object({
    content_block: z.union([
        zAnthropicTextBlock,
        zAnthropicToolUseBlock,
        zAnthropicThinkingBlock,
        zAnthropicRedactedThinkingBlock,
        zOrAnthropicServerToolUseBlock,
        zAnthropicWebSearchToolResult,
        zAnthropicWebFetchToolResult,
        zAnthropicCodeExecutionToolResult,
        zAnthropicBashCodeExecutionToolResult,
        zAnthropicTextEditorCodeExecutionToolResult,
        zAnthropicToolSearchToolResult,
        zAnthropicContainerUpload,
        zAnthropicCompactionBlock,
        zAnthropicAdvisorToolResult,
        zOrAnthropicShellToolResult,
        zOrAnthropicBashToolResult,
        zOrAnthropicToolSearchResult,
        z.object({
            content: z.string().nullable(),
            encrypted_content: z.string().nullish(),
            type: z.union([
                z.enum(['compaction']),
                z.string()
            ])
        })
    ]),
    index: z.int(),
    type: z.union([
        z.enum(['content_block_start']),
        z.string()
    ])
});

export const zOrAnthropicContentBlock = z.discriminatedUnion('type', [
    zAnthropicTextBlock.extend({ type: z.literal('text') }),
    zAnthropicToolUseBlock.extend({ type: z.literal('tool_use') }),
    zAnthropicThinkingBlock.extend({ type: z.literal('thinking') }),
    zAnthropicRedactedThinkingBlock.extend({ type: z.literal('redacted_thinking') }),
    zOrAnthropicServerToolUseBlock.extend({ type: z.literal('server_tool_use') }),
    zAnthropicWebSearchToolResult.extend({ type: z.literal('web_search_tool_result') }),
    zAnthropicWebFetchToolResult.extend({ type: z.literal('web_fetch_tool_result') }),
    zAnthropicCodeExecutionToolResult.extend({ type: z.literal('code_execution_tool_result') }),
    zAnthropicBashCodeExecutionToolResult.extend({ type: z.literal('bash_code_execution_tool_result') }),
    zAnthropicTextEditorCodeExecutionToolResult.extend({ type: z.literal('text_editor_code_execution_tool_result') }),
    zAnthropicToolSearchToolResult.extend({ type: z.literal('tool_search_tool_result') }),
    zAnthropicContainerUpload.extend({ type: z.literal('container_upload') }),
    zAnthropicCompactionBlock.extend({ type: z.literal('compaction') }),
    zAnthropicAdvisorToolResult.extend({ type: z.literal('advisor_tool_result') }),
    zOrAnthropicShellToolResult.extend({ type: z.literal('openrouter_shell_tool_result') }),
    zOrAnthropicBashToolResult.extend({ type: z.literal('openrouter_bash_tool_result') }),
    zOrAnthropicToolSearchResult.extend({ type: z.literal('openrouter_tool_search_result') })
]);

/**
 * Base Anthropic Messages API response before OpenRouter extensions
 */
export const zBaseMessagesResult = z.object({
    container: zAnthropicContainer,
    content: z.array(zOrAnthropicContentBlock),
    id: z.string(),
    input_transformations: z.array(zAnthropicInputTransformation).nullish(),
    model: z.string(),
    role: z.union([
        z.enum(['assistant']),
        z.string()
    ]),
    stop_details: zAnthropicRefusalStopDetails,
    stop_reason: zOrAnthropicStopReason,
    stop_sequence: z.string().nullable(),
    type: z.union([
        z.enum(['message']),
        z.string()
    ]),
    usage: zAnthropicUsage.and(z.object({
        iterations: z.array(zAnthropicUsageIteration).optional(),
        speed: zAnthropicSpeed.optional()
    }))
});

/**
 * Event sent at the start of a streaming message
 */
export const zMessagesStartEvent = z.object({
    message: z.object({
        container: zAnthropicContainer,
        content: z.array(zOrAnthropicContentBlock),
        id: z.string(),
        input_transformations: z.array(zAnthropicInputTransformation).nullish(),
        model: z.string(),
        provider: z.union([
            z.enum([
                'Atoma',
                'Cent-ML',
                'CrofAI',
                'Enfer',
                'GoPomelo',
                'HuggingFace',
                'Hyperbolic',
                'Hyperbolic 2',
                'InoCloud',
                'Kluster',
                'Lambda',
                'Lepton',
                'Lynn 2',
                'Lynn',
                'Mancer',
                'Modal',
                'NCompass',
                'Nineteen',
                'OctoAI',
                'Recursal',
                'Reflection',
                'Replicate',
                'SambaNova 2',
                'SF Compute',
                'Targon',
                'Together 2',
                'Ubicloud',
                '01.AI',
                'AkashML',
                'AI21',
                'AionLabs',
                'Alibaba',
                'Ambient',
                'Ant Digital',
                'Baidu',
                'Amazon Bedrock',
                'Amazon Nova',
                'Anthropic',
                'AnyScale',
                'Arcee AI',
                'AssemblyAI',
                'AtlasCloud',
                'Avian',
                'Azure',
                'BaseTen',
                'BytePlus',
                'Black Forest Labs',
                'Celeris',
                'Cerebras',
                'Chutes',
                'Cirrascale',
                'Claude Platform on AWS',
                'Clarifai',
                'Cloudflare',
                'Cohere',
                'CoreWeave',
                'Cosine',
                'Crucible',
                'Crusoe',
                'Darkbloom',
                'Databricks',
                'Decart',
                'Deepgram',
                'DeepInfra',
                'DeepSeek',
                'DekaLLM',
                'DigitalOcean',
                'Doubleword',
                'ElevenLabs',
                'Fal',
                'Featherless',
                'Fireworks',
                'Fish Audio',
                'Friendli',
                'GMICloud',
                'Google',
                'Google AI Studio',
                'Groq',
                'HeyGen',
                'Inception',
                'Inceptron',
                'InferenceNet',
                'Ionstream',
                'Infermatic',
                'Io Net',
                'Inferact vLLM',
                'Inflection',
                'KT',
                'LangChain',
                'Liquid',
                'Makora',
                'Mara',
                'Mancer 2',
                'Meta',
                'Minimax',
                'ModelRun',
                'Mistral',
                'Modular',
                'Moonshot AI',
                'Morph',
                'VoyageAI by MongoDB',
                'TypeSafe',
                'Near AI',
                'Nebius',
                'Nex AGI',
                'NextBit',
                'Novita',
                'Nvidia',
                'Ollama',
                'OpenAI',
                'OpenInference',
                'Parallel',
                'Parasail',
                'ParetoAlpha',
                'Pareto Inference',
                'Particle AI',
                'Pearl Research',
                'Poolside',
                'PrimaLabs',
                'PrimeIntellect',
                'Perceptron',
                'Perplexity',
                'Phala',
                'Recraft',
                'Recursive',
                'Reka',
                'Relace',
                'Respan',
                'River',
                'Sail Research',
                'Sakana AI',
                'SambaNova',
                'ScaleDown',
                'Seed',
                'SiliconFlow',
                'Sourceful',
                'Speechify',
                'StepFun',
                'Stealth',
                'StreamLake',
                'Switchpoint',
                'Tencent',
                'Tenstorrent',
                'Thinking Machines',
                'Together',
                'Unbiased',
                'Upstage',
                'Venice',
                'Wafer',
                'WandB',
                'Quiver',
                'Krea',
                'Runway',
                'Xiaomi',
                'xAI',
                'Z.AI',
                'FakeProvider'
            ]),
            z.string()
        ]).optional(),
        role: z.union([
            z.enum(['assistant']),
            z.string()
        ]),
        stop_details: zAnthropicRefusalStopDetails,
        stop_reason: z.unknown(),
        stop_sequence: z.unknown(),
        type: z.union([
            z.enum(['message']),
            z.string()
        ]),
        usage: zAnthropicUsage.and(z.object({
            iterations: z.array(zAnthropicUsageIteration).optional(),
            speed: zAnthropicSpeed.optional()
        }))
    }),
    type: z.union([
        z.enum(['message_start']),
        z.string()
    ])
});

/**
 * Router-owned deferred discovery result for continuation.
 */
export const zOrAnthropicToolSearchResultParam = z.object({
    content: z.record(z.string(), z.unknown()),
    tool_use_id: z.string(),
    type: z.enum(['openrouter_tool_search_result'])
});

/**
 * Anthropic message with OpenRouter extensions
 */
export const zMessagesMessageParam = z.object({
    clear_at: zAnthropicSystemClearAt.optional(),
    content: z.union([
        z.string(),
        z.array(z.union([
            zAnthropicTextBlockParam,
            zAnthropicImageBlockParam,
            zAnthropicDocumentBlockParam,
            z.object({
                cache_control: zAnthropicCacheControlDirective.optional(),
                id: z.string(),
                input: z.unknown().optional(),
                name: z.string(),
                type: z.enum(['tool_use'])
            }),
            z.object({
                cache_control: zAnthropicCacheControlDirective.optional(),
                content: z.union([
                    z.string(),
                    z.array(z.union([
                        zAnthropicTextBlockParam,
                        zAnthropicImageBlockParam,
                        z.object({
                            tool_name: z.string(),
                            type: z.enum(['tool_reference'])
                        }),
                        zAnthropicSearchResultBlockParam,
                        zAnthropicDocumentBlockParam
                    ]))
                ]).optional(),
                is_error: z.boolean().optional(),
                tool_use_id: z.string(),
                type: z.enum(['tool_result'])
            }),
            z.object({
                signature: z.string(),
                thinking: z.string(),
                type: z.enum(['thinking'])
            }),
            z.object({
                data: z.string(),
                type: z.enum(['redacted_thinking'])
            }),
            z.object({
                cache_control: zAnthropicCacheControlDirective.optional(),
                id: z.string(),
                input: z.unknown().optional(),
                name: z.string(),
                type: z.enum(['server_tool_use'])
            }),
            z.object({
                cache_control: zAnthropicCacheControlDirective.optional(),
                content: z.union([
                    z.array(zAnthropicWebSearchResultBlockParam),
                    z.object({
                        error_code: z.enum([
                            'invalid_tool_input',
                            'unavailable',
                            'max_uses_exceeded',
                            'too_many_requests',
                            'query_too_long',
                            'request_too_large'
                        ]),
                        type: z.enum(['web_search_tool_result_error'])
                    })
                ]),
                tool_use_id: z.string(),
                type: z.enum(['web_search_tool_result'])
            }),
            zAnthropicSearchResultBlockParam,
            z.object({
                cache_control: zAnthropicCacheControlDirective.optional(),
                content: z.string().nullable(),
                encrypted_content: z.string().nullish(),
                type: z.enum(['compaction'])
            }),
            zMessagesAdvisorToolResultBlock,
            zMessagesToolAdditionBlock,
            zMessagesToolRemovalBlock,
            zMessagesShellToolResultBlock,
            zMessagesBashToolResultBlock,
            zOrAnthropicToolSearchResultParam,
            zMessagesToolSearchToolResultBlock,
            zMessagesMcpToolUseBlock,
            zMessagesMcpToolResultBlock
        ]))
    ]),
    output_config: zAnthropicMessageOutputConfig.optional(),
    role: z.enum([
        'user',
        'assistant',
        'system'
    ])
});

export const zOpenAiResponseCustomToolCall = z.object({
    async: z.boolean().optional(),
    call_id: z.string(),
    id: z.string().optional(),
    input: z.string(),
    name: z.string(),
    namespace: z.string().optional(),
    type: z.union([
        z.enum(['custom_tool_call']),
        z.string()
    ])
});

export const zOpenAiResponsesCodeInterpreterCallCodeDelta = z.object({
    delta: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.code_interpreter_call_code.delta']),
        z.string()
    ])
});

/**
 * Incremental chunk of code being streamed for a `code_interpreter_call`.
 */
export const zCodeInterpreterCallCodeDeltaEvent = zOpenAiResponsesCodeInterpreterCallCodeDelta.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesCodeInterpreterCallCodeDone = z.object({
    code: z.string(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.code_interpreter_call_code.done']),
        z.string()
    ])
});

/**
 * Emitted when code streaming completes for a `code_interpreter_call`.
 */
export const zCodeInterpreterCallCodeDoneEvent = zOpenAiResponsesCodeInterpreterCallCodeDone.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesCodeInterpreterCallCompleted = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.code_interpreter_call.completed']),
        z.string()
    ])
});

/**
 * Code interpreter call completed
 */
export const zCodeInterpreterCallCompletedEvent = zOpenAiResponsesCodeInterpreterCallCompleted.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesCodeInterpreterCallInProgress = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.code_interpreter_call.in_progress']),
        z.string()
    ])
});

/**
 * Code interpreter call in progress
 */
export const zCodeInterpreterCallInProgressEvent = zOpenAiResponsesCodeInterpreterCallInProgress.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesCodeInterpreterCallInterpreting = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.code_interpreter_call.interpreting']),
        z.string()
    ])
});

/**
 * Code interpreter is executing the code
 */
export const zCodeInterpreterCallInterpretingEvent = zOpenAiResponsesCodeInterpreterCallInterpreting.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesImageGenCallCompleted = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.image_generation_call.completed']),
        z.string()
    ])
});

/**
 * Image generation call completed
 */
export const zImageGenCallCompletedEvent = zOpenAiResponsesImageGenCallCompleted.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesImageGenCallGenerating = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.image_generation_call.generating']),
        z.string()
    ])
});

/**
 * Image generation call is generating
 */
export const zImageGenCallGeneratingEvent = zOpenAiResponsesImageGenCallGenerating.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesImageGenCallInProgress = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.image_generation_call.in_progress']),
        z.string()
    ])
});

/**
 * Image generation call in progress
 */
export const zImageGenCallInProgressEvent = zOpenAiResponsesImageGenCallInProgress.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesImageGenCallPartialImage = z.object({
    item_id: z.string(),
    output_index: z.int(),
    partial_image_b64: z.string(),
    partial_image_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.image_generation_call.partial_image']),
        z.string()
    ])
});

/**
 * Image generation call with partial image
 */
export const zImageGenCallPartialImageEvent = zOpenAiResponsesImageGenCallPartialImage.and(z.record(z.string(), z.unknown()));

export const zOpenAiResponsesRefusalContent = z.object({
    refusal: z.string(),
    type: z.union([
        z.enum(['refusal']),
        z.string()
    ])
});

export const zOpenAiResponsesResponseStatus = z.union([
    z.enum([
        'completed',
        'incomplete',
        'in_progress',
        'failed',
        'cancelled',
        'queued'
    ]),
    z.string()
]);

export const zOpenAiResponsesSearchCompleted = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.web_search_call.completed']),
        z.string()
    ])
});

export const zOpenAiResponsesTruncation = z.enum(['auto', 'disabled']).nullable();

export const zOpenAiResponsesUsage = z.object({
    input_tokens: z.int(),
    input_tokens_details: z.object({
        cache_write_tokens: z.int().nullish(),
        cached_tokens: z.int()
    }),
    output_tokens: z.int(),
    output_tokens_details: z.object({
        reasoning_tokens: z.int()
    }),
    total_tokens: z.int()
});

export const zOpenAiResponsesWebSearchCallInProgress = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.web_search_call.in_progress']),
        z.string()
    ])
});

export const zOpenAiResponsesWebSearchCallSearching = z.object({
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.web_search_call.searching']),
        z.string()
    ])
});

/**
 * Alternative token with its log probability
 */
export const zOpenResponsesTopLogprobs = z.object({
    bytes: z.array(z.int()).optional(),
    logprob: z.number().optional(),
    token: z.string().optional()
});

/**
 * Log probability information for a token
 */
export const zOpenResponsesLogProbs = z.object({
    bytes: z.array(z.int()).optional(),
    logprob: z.number(),
    token: z.string(),
    top_logprobs: z.array(zOpenResponsesTopLogprobs).optional()
});

/**
 * Event emitted when a text delta is streamed
 */
export const zBaseTextDeltaEvent = z.object({
    content_index: z.int(),
    delta: z.string(),
    item_id: z.string(),
    logprobs: z.array(zOpenResponsesLogProbs),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.output_text.delta']),
        z.string()
    ])
});

/**
 * Event emitted when text streaming is complete
 */
export const zBaseTextDoneEvent = z.object({
    content_index: z.int(),
    item_id: z.string(),
    logprobs: z.array(zOpenResponsesLogProbs),
    output_index: z.int(),
    sequence_number: z.int(),
    text: z.string(),
    type: z.union([
        z.enum(['response.output_text.done']),
        z.string()
    ])
});

/**
 * An openrouter:advisor server tool output item
 */
export const zOutputAdvisorServerToolItem = z.object({
    advice: z.string().optional(),
    error: z.string().optional(),
    id: z.string().optional(),
    instance_name: z.string().optional(),
    model: z.string().optional(),
    prompt: z.string().optional(),
    status: zFailableToolCallStatus,
    type: z.union([
        z.enum(['openrouter:advisor']),
        z.string()
    ])
});

/**
 * A native `apply_patch_call` output item matching OpenAI's Responses API shape. Emitted when the client requested the `apply_patch` shorthand.
 */
export const zOutputApplyPatchCallItem = z.object({
    call_id: z.string(),
    id: z.string(),
    operation: zApplyPatchCallOperation,
    status: zApplyPatchCallStatus,
    type: z.union([
        z.enum(['apply_patch_call']),
        z.string()
    ])
});

/**
 * An openrouter:apply_patch server tool output item. The turn halts when validation succeeds so the client can apply the patch and echo an `apply_patch_call_output` on the next turn.
 */
export const zOutputApplyPatchServerToolItem = z.object({
    call_id: z.string().optional(),
    error: z.string().optional(),
    id: z.string().optional(),
    operation: zApplyPatchCallOperation.optional(),
    status: zFailableToolCallStatus,
    type: z.union([
        z.enum(['openrouter:apply_patch']),
        z.string()
    ])
});

/**
 * A client tool call that OpenRouter Armor blocked. Emitted in place of the call when `plugins[armor].output_mode` is `custom_item`.
 */
export const zOutputArmorBlockedItem = z.object({
    arguments: z.string(),
    call_id: z.string(),
    explanation: z.string(),
    id: z.string(),
    name: z.string(),
    namespace: z.string().optional(),
    reason: z.string(),
    status: z.union([
        z.enum(['completed']),
        z.string()
    ]),
    type: z.union([
        z.enum(['openrouter:armor_blocked']),
        z.string()
    ])
});

/**
 * An openrouter:bash server tool output item
 */
export const zOutputBashServerToolItem = z.object({
    arguments: z.string().nullish(),
    call_id: z.string().nullish(),
    command: z.string().optional(),
    container_id: z.string().optional(),
    error: z.string().optional(),
    exitCode: z.int().optional(),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.union([
            z.enum(['container_file_citation']),
            z.string()
        ])
    })).optional(),
    id: z.string().optional(),
    status: zFailableToolCallStatus,
    stderr: z.string().optional(),
    stdout: z.string().optional(),
    type: z.union([
        z.enum(['openrouter:bash']),
        z.string()
    ])
});

/**
 * A compaction output item carrying the encrypted summary of the compacted conversation. Emitted in reply to a `compaction_trigger` input item.
 */
export const zOutputCompactionItem = z.object({
    created_by: z.string().optional(),
    encrypted_content: z.string(),
    id: z.string(),
    type: z.union([
        z.enum(['compaction']),
        z.string()
    ])
});

export const zOutputComputerCallItem = z.object({
    action: z.unknown().optional(),
    call_id: z.string(),
    id: z.string().optional(),
    pending_safety_checks: z.array(z.object({
        code: z.string(),
        id: z.string(),
        message: z.string()
    })),
    status: z.union([
        z.enum([
            'completed',
            'incomplete',
            'in_progress'
        ]),
        z.string()
    ]),
    type: z.union([
        z.enum(['computer_call']),
        z.string()
    ])
});

/**
 * A call to a custom (freeform-grammar) tool created by the model — distinct from `function_call`. Used for tools like Codex CLI's `apply_patch` whose payload is opaque text rather than JSON arguments.
 */
export const zOutputCustomToolCallItem = z.object({
    async: z.boolean().optional(),
    call_id: z.string(),
    id: z.string().optional(),
    input: z.string(),
    name: z.string(),
    namespace: z.string().optional(),
    status: z.union([
        z.enum([
            'in_progress',
            'completed',
            'incomplete'
        ]),
        z.string()
    ]).optional(),
    type: z.union([
        z.enum(['custom_tool_call']),
        z.string()
    ])
});

/**
 * An openrouter:datetime server tool output item
 */
export const zOutputDatetimeItem = z.object({
    datetime: z.string(),
    error: z.string().optional(),
    id: z.string().optional(),
    status: zFailableToolCallStatus,
    timezone: z.string(),
    type: z.union([
        z.enum(['openrouter:datetime']),
        z.string()
    ])
});

/**
 * An openrouter:image_generation server tool output item
 */
export const zOutputImageGenerationServerToolItem = z.object({
    error: z.string().optional(),
    id: z.string().optional(),
    imageB64: z.string().optional(),
    imageUrl: z.string().optional(),
    prompt: z.string().optional(),
    result: z.string().nullish(),
    revisedPrompt: z.string().optional(),
    status: zFailableToolCallStatus,
    type: z.union([
        z.enum(['openrouter:image_generation']),
        z.string()
    ])
});

export const zOutputItemApplyPatchCall = z.object({
    call_id: z.string(),
    created_by: z.string().optional(),
    id: z.string(),
    operation: z.discriminatedUnion('type', [
        zApplyPatchCreateFileOperation.extend({ type: z.literal('create_file') }),
        zApplyPatchUpdateFileOperation.extend({ type: z.literal('update_file') }),
        zApplyPatchDeleteFileOperation.extend({ type: z.literal('delete_file') })
    ]),
    status: z.union([
        z.enum(['in_progress', 'completed']),
        z.string()
    ]),
    type: z.union([
        z.enum(['apply_patch_call']),
        z.string()
    ])
});

export const zOutputItemCodeInterpreterCall = z.object({
    code: z.string().nullish(),
    container_id: z.string().optional(),
    id: z.string(),
    outputs: z.array(z.union([
        zCodeInterpreterLogsOutput,
        zCodeInterpreterImageOutput,
        zCodeInterpreterFileOutput
    ])).nullish(),
    status: z.union([
        z.enum([
            'in_progress',
            'completed',
            'incomplete',
            'interpreting',
            'failed'
        ]),
        z.string()
    ]),
    type: z.union([
        z.enum(['code_interpreter_call']),
        z.string()
    ])
});

/**
 * A code interpreter execution call with outputs
 */
export const zCodeInterpreterCallItem = zOutputItemCodeInterpreterCall.and(z.record(z.string(), z.unknown()));

/**
 * A code interpreter execution call with outputs
 */
export const zOutputCodeInterpreterCallItem = zCodeInterpreterCallItem.and(z.record(z.string(), z.unknown()));

export const zOutputItemCompaction = z.object({
    created_by: z.string().optional(),
    encrypted_content: z.string(),
    id: z.string(),
    type: z.union([
        z.enum(['compaction']),
        z.string()
    ])
});

export const zOutputItemCustomToolCall = z.object({
    async: z.boolean().optional(),
    call_id: z.string(),
    id: z.string().optional(),
    input: z.string(),
    name: z.string(),
    namespace: z.string().optional(),
    status: z.union([
        z.enum([
            'in_progress',
            'completed',
            'incomplete'
        ]),
        z.string()
    ]).optional(),
    type: z.union([
        z.enum(['custom_tool_call']),
        z.string()
    ])
});

export const zOutputItemFunctionCall = z.object({
    arguments: z.string(),
    async: z.boolean().optional(),
    call_id: z.string(),
    id: z.string().optional(),
    name: z.string(),
    namespace: z.string().optional(),
    status: z.union([
        z.union([
            z.enum(['completed']),
            z.string()
        ]),
        z.union([
            z.enum(['incomplete']),
            z.string()
        ]),
        z.union([
            z.enum(['in_progress']),
            z.string()
        ])
    ]).optional(),
    type: z.union([
        z.enum(['function_call']),
        z.string()
    ])
});

export const zOutputFunctionCallItem = zOutputItemFunctionCall.and(z.object({
    subagent_id: z.string().optional(),
    subagent_items: z.array(z.object({
        type: z.string()
    })).optional()
}));

export const zOutputItemImageGenerationCall = z.object({
    id: z.string(),
    result: z.string().nullish().default(null),
    status: zImageGenerationStatus,
    type: z.union([
        z.enum(['image_generation_call']),
        z.string()
    ])
});

export const zOutputImageGenerationCallItem = zOutputItemImageGenerationCall.and(z.object({
    prompt: z.string().optional()
}));

export const zOutputItemMcpApprovalRequest = z.object({
    arguments: z.string(),
    id: z.string(),
    name: z.string(),
    server_label: z.string(),
    type: z.union([
        z.enum(['mcp_approval_request']),
        z.string()
    ])
});

export const zOutputItemMcpCall = z.object({
    approval_request_id: z.string().nullish(),
    arguments: z.string(),
    error: z.union([
        z.string(),
        z.object({
            code: z.int(),
            message: z.string(),
            type: z.union([
                z.enum(['mcp_protocol_error']),
                z.string()
            ])
        }),
        z.object({
            content: z.unknown().optional(),
            type: z.union([
                z.enum(['mcp_tool_execution_error']),
                z.string()
            ])
        }),
        z.object({
            code: z.int(),
            message: z.string(),
            type: z.union([
                z.enum(['http_error']),
                z.string()
            ])
        })
    ]).nullish(),
    id: z.string(),
    name: z.string(),
    output: z.string().nullish(),
    server_label: z.string(),
    status: z.union([
        z.enum([
            'in_progress',
            'completed',
            'incomplete',
            'calling',
            'failed'
        ]),
        z.string()
    ]).optional(),
    type: z.union([
        z.enum(['mcp_call']),
        z.string()
    ])
});

export const zOutputItemMcpListTools = z.object({
    error: z.string().nullish(),
    id: z.string(),
    server_label: z.string(),
    tools: z.array(z.object({
        annotations: z.unknown().optional(),
        description: z.string().nullish(),
        input_schema: z.record(z.string(), z.unknown()),
        name: z.string()
    })),
    type: z.union([
        z.enum(['mcp_list_tools']),
        z.string()
    ])
});

/**
 * A native client-executed tool_search_call item returned by OpenAI Responses
 */
export const zOutputItemToolSearchCall = z.object({
    arguments: z.unknown().optional(),
    call_id: z.string(),
    execution: z.union([
        z.enum(['client']),
        z.string()
    ]).optional().default('client'),
    id: z.string().optional(),
    status: z.union([
        z.enum([
            'in_progress',
            'completed',
            'incomplete'
        ]),
        z.string()
    ]).optional().default('completed'),
    type: z.union([
        z.enum(['tool_search_call']),
        z.string()
    ])
});

export const zOutputModality = z.union([
    z.enum([
        'text',
        'image',
        'embeddings',
        'audio',
        'video',
        'rerank',
        'decisions',
        'speech',
        'transcription'
    ]),
    z.string()
]);

/**
 * Model architecture information
 */
export const zModelArchitecture = z.object({
    input_modalities: z.array(zInputModality),
    instruct_type: zInstructType.optional(),
    modality: z.string().nullable(),
    output_modalities: z.array(zOutputModality),
    tokenizer: zModelGroup.optional()
});

export const zOutputModalityEnum = z.enum(['text', 'image']);

/**
 * An openrouter:experimental__search_models server tool output item
 */
export const zOutputSearchModelsServerToolItem = z.object({
    arguments: z.string().optional(),
    error: z.string().optional(),
    id: z.string().optional(),
    query: z.string().optional(),
    status: zFailableToolCallStatus,
    type: z.union([
        z.enum(['openrouter:experimental__search_models']),
        z.string()
    ])
});

/**
 * An openrouter:subagent server tool output item
 */
export const zOutputSubagentServerToolItem = z.object({
    call_id: z.string().optional(),
    error: z.string().optional(),
    id: z.string().optional(),
    instance_name: z.string().optional(),
    model: z.string().optional(),
    name: z.string().optional(),
    outcome: z.string().optional(),
    status: zFailableToolCallStatus,
    task_description: z.string().optional(),
    task_name: z.string().optional(),
    type: z.union([
        z.enum(['openrouter:subagent']),
        z.string()
    ])
});

/**
 * An openrouter:tool_search server tool output item
 */
export const zOutputToolSearchServerToolItem = z.object({
    arguments: z.string().optional(),
    call_id: z.string().optional(),
    catalog_changes: z.string().optional(),
    catalog_index: z.string().optional(),
    catalog_index_note: z.boolean().optional(),
    error: z.string().optional(),
    format: z.union([
        z.enum(['compact']),
        z.string()
    ]).optional(),
    hint: z.string().optional(),
    id: z.string().optional(),
    matches: z.array(z.object({
        definition: z.record(z.string(), z.unknown()),
        schema_digest: z.string(),
        tool_id: z.string()
    })).optional(),
    query: z.string().optional(),
    sources: z.record(z.string(), z.array(z.string())).optional(),
    status: zFailableToolCallStatus,
    turn_call_ids: z.array(z.string()).optional(),
    type: z.union([
        z.enum(['openrouter:tool_search']),
        z.string()
    ])
});

/**
 * An openrouter:web_search server tool output item
 */
export const zOutputWebSearchServerToolItem = z.object({
    action: z.object({
        query: z.string(),
        sources: z.array(z.object({
            type: z.union([
                z.enum(['url']),
                z.string()
            ]),
            url: z.string()
        })).optional(),
        type: z.union([
            z.enum(['search']),
            z.string()
        ])
    }).optional(),
    error: z.string().optional(),
    id: z.string().optional(),
    status: zFailableToolCallStatus,
    type: z.union([
        z.enum(['openrouter:web_search']),
        z.string()
    ])
});

/**
 * The engine to use for parsing PDF files. "pdf-text" is deprecated and automatically redirected to "cloudflare-ai".
 */
export const zPdfParserEngine = z.union([
    z.enum([
        'mistral-ocr',
        'native',
        'cloudflare-ai'
    ]),
    z.enum(['pdf-text'])
]);

/**
 * Options for PDF parsing.
 */
export const zPdfParserOptions = z.object({
    engine: zPdfParserEngine.optional()
});

export const zFileParserPlugin = z.object({
    enabled: z.boolean().optional(),
    id: z.enum(['file-parser']),
    pdf: zPdfParserOptions.optional()
});

export const zParameter = z.union([
    z.enum([
        'temperature',
        'top_p',
        'top_k',
        'min_p',
        'top_a',
        'frequency_penalty',
        'presence_penalty',
        'repetition_penalty',
        'max_tokens',
        'max_completion_tokens',
        'logit_bias',
        'logprobs',
        'top_logprobs',
        'prediction',
        'seed',
        'response_format',
        'structured_outputs',
        'strict_tool_schemas',
        'stop',
        'tools',
        'tool_choice',
        'parallel_tool_calls',
        'include_reasoning',
        'reasoning',
        'reasoning_effort',
        'web_search_options',
        'verbosity'
    ]),
    z.string()
]);

/**
 * A request parameter descriptor: `type` is range, integer, boolean, enum, array, object or unknown, with the constraint fields of that type.
 */
export const zParameterDescriptor = z.object({
    default: z.union([
        z.string(),
        z.number(),
        z.boolean()
    ]).optional(),
    items: z.lazy((): any => zParameterDescriptor).optional(),
    max: z.number().optional(),
    max_items: z.int().gte(1).optional(),
    min: z.number().optional(),
    properties: z.record(z.string(), z.lazy((): any => zParameterDescriptor)).optional(),
    type: z.union([
        z.enum([
            'range',
            'integer',
            'boolean',
            'enum',
            'array',
            'object',
            'unknown'
        ]),
        z.string()
    ]),
    unit: z.union([
        z.enum([
            'second',
            'pixel',
            'byte',
            'token',
            'character'
        ]),
        z.string()
    ]).optional(),
    values: z.array(z.union([z.string(), z.number()])).optional()
});

export const zModelInputModalityV2 = z.union([
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_inputs: z.object({
            max_context_length: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.int().gte(1)
            }).optional(),
            max_prompt_length: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.int().gte(1)
            }).optional()
        }).optional(),
        type: z.union([
            z.enum(['text']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_inputs: z.object({
            detail_levels: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum([
                        'auto',
                        'low',
                        'high',
                        'original'
                    ]), z.string()]))
            }).optional(),
            formats: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum([
                        'image/png',
                        'image/jpeg',
                        'image/webp',
                        'image/gif'
                    ]), z.string()]))
            }).optional(),
            max_content_size_bytes: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.int().gte(1)
            }).optional(),
            references: z.object({
                max: z.int().optional(),
                min: z.int().optional(),
                type: z.union([
                    z.enum(['integer']),
                    z.string()
                ]),
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional()
            }).optional(),
            role: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum([
                        'reference',
                        'first_frame',
                        'last_frame'
                    ]), z.string()]))
            }).optional(),
            sources: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum(['url', 'base64']), z.string()]))
            }).optional()
        }).optional(),
        type: z.union([
            z.enum(['image']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_inputs: z.object({
            formats: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum(['video/mp4', 'video/webm']), z.string()]))
            }).optional(),
            max_content_size_bytes: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.int().gte(1)
            }).optional(),
            max_duration_seconds: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.number().gt(0)
            }).optional(),
            sources: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum(['url', 'base64']), z.string()]))
            }).optional()
        }).optional(),
        type: z.union([
            z.enum(['video']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_inputs: z.object({
            formats: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum([
                        'audio/wav',
                        'audio/mpeg',
                        'audio/pcm',
                        'audio/pcmu',
                        'audio/pcma'
                    ]), z.string()]))
            }).optional(),
            max_content_size_bytes: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.int().gte(1)
            }).optional(),
            max_duration_seconds: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.number().gt(0)
            }).optional(),
            sources: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum(['url', 'base64']), z.string()]))
            }).optional()
        }).optional(),
        type: z.union([
            z.enum(['audio']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_inputs: z.object({
            formats: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum([
                        'application/pdf',
                        'text/plain',
                        'text/markdown',
                        'text/html',
                        'text/csv',
                        'application/json'
                    ]), z.string()]))
            }).optional(),
            max_content_size_bytes: z.object({
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional(),
                value: z.int().gte(1)
            }).optional(),
            references: z.object({
                max: z.int().optional(),
                min: z.int().optional(),
                type: z.union([
                    z.enum(['integer']),
                    z.string()
                ]),
                unit: z.union([
                    z.enum([
                        'second',
                        'pixel',
                        'byte',
                        'token',
                        'character'
                    ]),
                    z.string()
                ]).optional()
            }).optional(),
            sources: z.object({
                type: z.union([
                    z.enum(['enum']),
                    z.string()
                ]),
                values: z.array(z.union([z.enum(['url', 'base64']), z.string()]))
            }).optional()
        }).optional(),
        type: z.union([
            z.enum(['file']),
            z.string()
        ])
    })
]);

export const zModelOutputModalityV2 = z.union([
    z.object({
        max_length: z.object({
            unit: z.union([
                z.enum([
                    'second',
                    'pixel',
                    'byte',
                    'token',
                    'character'
                ]),
                z.string()
            ]).optional(),
            value: z.int().gte(1)
        }).optional(),
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        streaming: z.boolean().optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['text']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        streaming: z.boolean().optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['image']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        streaming: z.boolean().optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['video']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        streaming: z.boolean().optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['speech']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        streaming: z.boolean().optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['transcription']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['embeddings']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['rerank']),
            z.string()
        ])
    }),
    z.object({
        max_choice_options: z.int().gte(1).optional(),
        max_score_levels: z.int().gte(1).optional(),
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['decisions']),
            z.string()
        ])
    }),
    z.object({
        passthrough_parameters: z.record(z.string(), zParameterDescriptor).optional(),
        streaming: z.boolean().optional(),
        supported_parameters: z.record(z.string(), zParameterDescriptor),
        type: z.union([
            z.enum(['audio']),
            z.string()
        ])
    })
]);

export const zParetoRouterPlugin = z.object({
    enabled: z.boolean().optional(),
    id: z.enum(['pareto-router']),
    max_price: z.number().gte(0).optional(),
    min_coding_score: z.number().gte(0).lte(1).optional(),
    price_source: z.enum(['prompt', 'weighted_avg']).optional()
});

/**
 * Error data for PayloadTooLargeResponse
 */
export const zPayloadTooLargeResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Payload Too Large - Request payload exceeds size limits
 */
export const zPayloadTooLargeResponse = z.object({
    error: zPayloadTooLargeResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Error data for PaymentRequiredResponse
 */
export const zPaymentRequiredResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Payment Required - Insufficient credits or quota to complete request
 */
export const zPaymentRequiredResponse = z.object({
    error: zPaymentRequiredResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Per-request token limits
 */
export const zPerRequestLimits = z.object({
    completion_tokens: z.number(),
    prompt_tokens: z.number()
}).nullable();

/**
 * Percentile-based latency cutoffs. All specified cutoffs must be met for an endpoint to be preferred.
 */
export const zPercentileLatencyCutoffs = z.object({
    p50: z.number().nullish(),
    p75: z.number().nullish(),
    p90: z.number().nullish(),
    p99: z.number().nullish()
});

/**
 * Latency percentiles in milliseconds over the last 30 minutes. Latency measures time to first token. Only visible when authenticated with an API key or cookie; returns null for unauthenticated requests.
 */
export const zPercentileStats = z.object({
    p50: z.number(),
    p75: z.number(),
    p90: z.number(),
    p99: z.number()
}).nullable();

export const zDecisions = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

export const zEmbeddings = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

export const zExtractions = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

export const zImageGeneration = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

/**
 * Percentile-based throughput cutoffs. All specified cutoffs must be met for an endpoint to be preferred.
 */
export const zPercentileThroughputCutoffs = z.object({
    p50: z.number().nullish(),
    p75: z.number().nullish(),
    p90: z.number().nullish(),
    p99: z.number().nullish()
});

/**
 * Categorical kind of a pipeline stage. Multiple plugins can share a type (e.g. all guardrail-level plugins emit `guardrail`); the `name` field disambiguates which plugin emitted it.
 */
export const zPipelineStageType = z.union([
    z.enum([
        'guardrail',
        'plugin',
        'server_tools',
        'response_healing',
        'context_compression'
    ]),
    z.string()
]);

export const zPipelineStage = z.object({
    cost_usd: z.number().nullish(),
    data: z.record(z.string(), z.unknown()).optional(),
    guardrail_id: z.string().optional(),
    guardrail_scope: z.string().optional(),
    name: z.string(),
    summary: z.string().optional(),
    type: zPipelineStageType
});

/**
 * Text content part for a predicted output.
 */
export const zPredictionContentText = z.object({
    text: z.string(),
    type: z.enum(['text'])
});

/**
 * Static predicted output content. Supported models can use this to reduce latency when much of the response is known in advance.
 */
export const zPrediction = z.object({
    content: z.union([
        z.string(),
        z.array(zPredictionContentText)
    ]),
    type: z.enum(['content'])
}).nullable();

/**
 * Preferred maximum latency (in seconds). Can be a number (applies to p50) or an object with percentile-specific cutoffs. Endpoints above the threshold(s) may still be used, but are deprioritized in routing. When using fallback models, this may cause a fallback model to be used instead of the primary model if it meets the threshold.
 */
export const zPreferredMaxLatency = z.union([
    z.number(),
    zPercentileLatencyCutoffs
]).nullable();

/**
 * Preferred minimum throughput (in tokens per second). Can be a number (applies to p50) or an object with percentile-specific cutoffs. Endpoints below the threshold(s) may still be used, but are deprioritized in routing. When using fallback models, this may cause a fallback model to be used instead of the primary model if it meets the threshold.
 */
export const zPreferredMinThroughput = z.union([
    z.number(),
    zPercentileThroughputCutoffs
]).nullable();

export const zPreviewWebSearchUserLocation = z.object({
    city: z.string().nullish(),
    country: z.string().nullish(),
    region: z.string().nullish(),
    timezone: z.string().nullish(),
    type: z.union([
        z.enum(['approximate']),
        z.string()
    ])
}).nullable();

/**
 * A conditional override of the base pricing. An entry applies only when all of its condition fields (e.g. min_prompt_tokens, or the utc_start/utc_end time window) match the request; among applicable entries, later entries win per price key; price keys absent from an entry inherit the base price.
 */
export const zPricingOverride = z.object({
    audio: z.string().optional(),
    completion: z.string().optional(),
    input_audio_cache: z.string().optional(),
    input_cache_read: z.string().optional(),
    input_cache_write: z.string().optional(),
    input_cache_write_1h: z.string().optional(),
    min_prompt_tokens: z.number().optional(),
    prompt: z.string().optional(),
    utc_days: z.array(z.union([z.enum([
            'monday',
            'tuesday',
            'wednesday',
            'thursday',
            'friday',
            'saturday',
            'sunday'
        ]), z.string()])).min(1).optional(),
    utc_end: z.number().optional(),
    utc_start: z.number().optional()
});

export const zPricing = z.object({
    audio: z.string().optional(),
    audio_output: z.string().optional(),
    completion: z.string(),
    discount: z.number().optional(),
    image: z.string().optional(),
    image_output: z.string().optional(),
    image_token: z.string().optional(),
    input_audio_cache: z.string().optional(),
    input_cache_read: z.string().optional(),
    input_cache_write: z.string().optional(),
    input_cache_write_1h: z.string().optional(),
    internal_reasoning: z.string().optional(),
    overrides: z.array(zPricingOverride).optional(),
    prompt: z.string(),
    request: z.string().optional(),
    web_search: z.string().optional()
});

/**
 * Marks an explicit prompt-cache boundary on this content block (OpenAI-style). Everything through the block carrying this marker is part of the candidate cached prefix. Supported natively by OpenAI GPT-5.6 and newer; on providers that use Anthropic-style `cache_control`, OpenRouter converts the marker to that format automatically. `ttl` ("30m" or "12h") overrides the request-level `prompt_cache_options.ttl` for this boundary; 12h writes bill at the higher cache-write rate.
 */
export const zPromptCacheBreakpoint = z.object({
    mode: z.union([
        z.enum(['explicit']),
        z.string()
    ]),
    ttl: z.string().nullish()
}).nullable();

/**
 * Text content part
 */
export const zChatContentText = z.object({
    cache_control: zChatContentCacheControl.optional(),
    prompt_cache_breakpoint: zPromptCacheBreakpoint.optional(),
    text: z.string(),
    type: z.union([
        z.enum(['text']),
        z.string()
    ])
});

/**
 * Content part for chat completion messages
 */
export const zChatContentItems = z.discriminatedUnion('type', [
    zChatContentText.extend({ type: z.literal('text') }),
    zChatContentImage.extend({ type: z.literal('image_url') }),
    zChatContentAudio.extend({ type: z.literal('input_audio') }),
    zLegacyChatContentVideo.extend({ type: z.literal('input_video') }),
    zChatContentVideo.extend({ type: z.literal('video_url') }),
    zChatContentFile.extend({ type: z.literal('file') })
]);

/**
 * Developer message
 */
export const zChatDeveloperMessage = z.object({
    configuration_update: zConfigurationUpdate.nullish(),
    content: z.union([
        z.string(),
        z.array(zChatContentText)
    ]),
    name: z.string().optional(),
    role: z.enum(['developer'])
});

/**
 * System message for setting behavior
 */
export const zChatSystemMessage = z.object({
    configuration_update: zConfigurationUpdate.nullish(),
    content: z.union([
        z.string(),
        z.array(zChatContentText)
    ]),
    name: z.string().optional(),
    role: z.enum(['system'])
});

/**
 * Tool response message
 */
export const zChatToolMessage = z.object({
    content: z.union([
        z.string(),
        z.array(zChatContentItems)
    ]),
    role: z.enum(['tool']),
    tool_call_id: z.string()
});

/**
 * User message
 */
export const zChatUserMessage = z.object({
    content: z.union([
        z.string(),
        z.array(zChatContentItems)
    ]),
    name: z.string().optional(),
    role: z.enum(['user'])
});

/**
 * Text input content item
 */
export const zInputText = z.object({
    prompt_cache_breakpoint: zPromptCacheBreakpoint.optional(),
    text: z.string(),
    type: z.union([
        z.enum(['input_text']),
        z.string()
    ])
});

/**
 * A message routed between agents in a multi-agent session
 */
export const zAgentMessageItem = z.object({
    agent: z.object({
        agent_name: z.string()
    }).nullish(),
    author: z.string(),
    content: z.array(z.union([
        zInputText,
        zInputImage.and(z.record(z.string(), z.unknown())),
        z.object({
            encrypted_content: z.string(),
            type: z.enum(['encrypted_content'])
        })
    ])),
    id: z.string().nullish(),
    recipient: z.string(),
    type: z.enum(['agent_message'])
});

export const zEasyInputMessage = z.object({
    content: z.union([
        z.array(z.union([
            zInputText,
            zInputImage.and(z.record(z.string(), z.unknown())),
            zInputFile,
            zInputAudio,
            zInputVideo
        ])),
        z.string()
    ]).nullish(),
    phase: z.union([
        z.enum(['commentary']),
        z.enum(['final_answer'])
    ]).nullish(),
    role: z.union([
        z.enum(['user']),
        z.enum(['system']),
        z.enum(['assistant']),
        z.enum(['developer'])
    ]),
    type: z.enum(['message']).optional()
});

export const zInputMessageItem = z.object({
    content: z.array(z.union([
        zInputText,
        zInputImage.and(z.record(z.string(), z.unknown())),
        zInputFile,
        zInputAudio,
        zInputVideo
    ])).nullish(),
    id: z.string().optional(),
    role: z.union([
        z.enum(['user']),
        z.enum(['system']),
        z.enum(['developer'])
    ]),
    type: z.enum(['message']).optional()
});

export const zOpenAiResponseCustomToolCallOutput = z.object({
    call_id: z.string(),
    id: z.string().optional(),
    output: z.union([
        z.string(),
        z.array(z.union([
            zInputText,
            zInputImage,
            zInputFile
        ]))
    ]),
    type: z.union([
        z.enum(['custom_tool_call_output']),
        z.string()
    ])
});

/**
 * The output from a custom (freeform-grammar) tool call execution. Mirrors `function_call_output` but is matched to a `custom_tool_call` rather than a `function_call`.
 */
export const zCustomToolCallOutputItem = zOpenAiResponseCustomToolCallOutput.and(z.object({
    output: z.union([
        z.string(),
        z.array(z.union([
            zInputText,
            zInputImage.and(z.record(z.string(), z.unknown())),
            zInputFile
        ]))
    ]).optional()
}));

export const zOpenAiResponseInputMessageItem = z.object({
    content: z.array(z.union([
        zInputText,
        zInputImage,
        zInputFile,
        zInputAudio
    ])),
    id: z.string(),
    role: z.union([
        z.union([
            z.enum(['user']),
            z.string()
        ]),
        z.union([
            z.enum(['system']),
            z.string()
        ]),
        z.union([
            z.enum(['developer']),
            z.string()
        ])
    ]),
    type: z.union([
        z.enum(['message']),
        z.string()
    ]).optional()
});

/**
 * Request-level prompt-cache controls. `mode: "explicit"` disables OpenAI-managed breakpoints so only blocks marked with `prompt_cache_breakpoint` are cached. `ttl` sets the minimum cache lifetime for every breakpoint the request writes: "30m" (default) or "12h" (billed at the higher 12h cache-write rate). Only supported by OpenAI GPT-5.6 and newer.
 */
export const zPromptCacheOptions = z.object({
    mode: z.union([
        z.enum(['explicit']),
        z.string()
    ]),
    ttl: z.string().nullish()
}).nullable();

export const zProviderName = z.union([
    z.enum([
        'Hyperbolic',
        'Modal',
        'AkashML',
        'AI21',
        'AionLabs',
        'Alibaba',
        'Ambient',
        'Ant Digital',
        'Baidu',
        'Amazon Bedrock',
        'Amazon Nova',
        'Anthropic',
        'AnyScale',
        'Arcee AI',
        'AssemblyAI',
        'AtlasCloud',
        'Avian',
        'Azure',
        'BaseTen',
        'BytePlus',
        'Black Forest Labs',
        'Celeris',
        'Cerebras',
        'Chutes',
        'Cirrascale',
        'Claude Platform on AWS',
        'Clarifai',
        'Cloudflare',
        'Cohere',
        'CoreWeave',
        'Cosine',
        'Crucible',
        'Crusoe',
        'Darkbloom',
        'Databricks',
        'Decart',
        'Deepgram',
        'DeepInfra',
        'DeepSeek',
        'DekaLLM',
        'DigitalOcean',
        'Doubleword',
        'ElevenLabs',
        'Fal',
        'Featherless',
        'Fireworks',
        'Fish Audio',
        'Friendli',
        'GMICloud',
        'Google',
        'Google AI Studio',
        'Groq',
        'HeyGen',
        'Inception',
        'Inceptron',
        'InferenceNet',
        'Ionstream',
        'Infermatic',
        'Io Net',
        'Inferact vLLM',
        'Inflection',
        'KT',
        'LangChain',
        'Liquid',
        'Makora',
        'Mara',
        'Mancer 2',
        'Meta',
        'Minimax',
        'ModelRun',
        'Mistral',
        'Modular',
        'Moonshot AI',
        'Morph',
        'VoyageAI by MongoDB',
        'TypeSafe',
        'Near AI',
        'Nebius',
        'Nex AGI',
        'NextBit',
        'Novita',
        'Nvidia',
        'Ollama',
        'OpenAI',
        'OpenInference',
        'Parallel',
        'Parasail',
        'ParetoAlpha',
        'Pareto Inference',
        'Particle AI',
        'Pearl Research',
        'Poolside',
        'PrimaLabs',
        'PrimeIntellect',
        'Perceptron',
        'Perplexity',
        'Phala',
        'Recraft',
        'Recursive',
        'Reka',
        'Relace',
        'Respan',
        'River',
        'Sail Research',
        'Sakana AI',
        'SambaNova',
        'ScaleDown',
        'Seed',
        'SiliconFlow',
        'Sourceful',
        'Speechify',
        'StepFun',
        'Stealth',
        'StreamLake',
        'Switchpoint',
        'Tencent',
        'Tenstorrent',
        'Thinking Machines',
        'Together',
        'Unbiased',
        'Upstage',
        'Venice',
        'Wafer',
        'WandB',
        'Quiver',
        'Krea',
        'Runway',
        'Xiaomi',
        'xAI',
        'Z.AI',
        'FakeProvider'
    ]),
    z.string()
]);

/**
 * Provider-specific options keyed by provider slug. The provider segment is case-insensitive; an endpoint tag after `/` must match the endpoint slug exactly. Only options for the matched provider are forwarded; the rest are ignored. Unrecognized keys are silently dropped.
 */
export const zProviderOptions = z.object({
    '01ai': z.record(z.string(), z.unknown()).optional(),
    ai21: z.record(z.string(), z.unknown()).optional(),
    'aion-labs': z.record(z.string(), z.unknown()).optional(),
    akashml: z.record(z.string(), z.unknown()).optional(),
    alibaba: z.record(z.string(), z.unknown()).optional(),
    'amazon-bedrock': z.record(z.string(), z.unknown()).optional(),
    'amazon-bedrock/claude-on-aws': z.record(z.string(), z.unknown()).optional(),
    'amazon-nova': z.record(z.string(), z.unknown()).optional(),
    ambient: z.record(z.string(), z.unknown()).optional(),
    antdigital: z.record(z.string(), z.unknown()).optional(),
    anthropic: z.record(z.string(), z.unknown()).optional(),
    'anthropic/2': z.record(z.string(), z.unknown()).optional(),
    anyscale: z.record(z.string(), z.unknown()).optional(),
    'arcee-ai': z.record(z.string(), z.unknown()).optional(),
    assemblyai: z.record(z.string(), z.unknown()).optional(),
    'atlas-cloud': z.record(z.string(), z.unknown()).optional(),
    atoma: z.record(z.string(), z.unknown()).optional(),
    avian: z.record(z.string(), z.unknown()).optional(),
    azure: z.record(z.string(), z.unknown()).optional(),
    baidu: z.record(z.string(), z.unknown()).optional(),
    baseten: z.record(z.string(), z.unknown()).optional(),
    'black-forest-labs': z.record(z.string(), z.unknown()).optional(),
    byteplus: z.record(z.string(), z.unknown()).optional(),
    celeris: z.record(z.string(), z.unknown()).optional(),
    centml: z.record(z.string(), z.unknown()).optional(),
    cerebras: z.record(z.string(), z.unknown()).optional(),
    chutes: z.record(z.string(), z.unknown()).optional(),
    cirrascale: z.record(z.string(), z.unknown()).optional(),
    clarifai: z.record(z.string(), z.unknown()).optional(),
    'claude-on-aws': z.record(z.string(), z.unknown()).optional(),
    cloudflare: z.record(z.string(), z.unknown()).optional(),
    cohere: z.record(z.string(), z.unknown()).optional(),
    coreweave: z.record(z.string(), z.unknown()).optional(),
    cosine: z.record(z.string(), z.unknown()).optional(),
    crofai: z.record(z.string(), z.unknown()).optional(),
    crucible: z.record(z.string(), z.unknown()).optional(),
    crusoe: z.record(z.string(), z.unknown()).optional(),
    darkbloom: z.record(z.string(), z.unknown()).optional(),
    databricks: z.record(z.string(), z.unknown()).optional(),
    decart: z.record(z.string(), z.unknown()).optional(),
    deepgram: z.record(z.string(), z.unknown()).optional(),
    deepinfra: z.record(z.string(), z.unknown()).optional(),
    deepseek: z.record(z.string(), z.unknown()).optional(),
    dekallm: z.record(z.string(), z.unknown()).optional(),
    digitalocean: z.record(z.string(), z.unknown()).optional(),
    doubleword: z.record(z.string(), z.unknown()).optional(),
    elevenlabs: z.record(z.string(), z.unknown()).optional(),
    enfer: z.record(z.string(), z.unknown()).optional(),
    'fake-provider': z.record(z.string(), z.unknown()).optional(),
    fal: z.record(z.string(), z.unknown()).optional(),
    featherless: z.record(z.string(), z.unknown()).optional(),
    fireworks: z.record(z.string(), z.unknown()).optional(),
    'fish-audio': z.record(z.string(), z.unknown()).optional(),
    friendli: z.record(z.string(), z.unknown()).optional(),
    gmicloud: z.record(z.string(), z.unknown()).optional(),
    'google-ai-studio': z.record(z.string(), z.unknown()).optional(),
    'google-vertex': z.record(z.string(), z.unknown()).optional(),
    gopomelo: z.record(z.string(), z.unknown()).optional(),
    groq: z.record(z.string(), z.unknown()).optional(),
    heygen: z.record(z.string(), z.unknown()).optional(),
    huggingface: z.record(z.string(), z.unknown()).optional(),
    hyperbolic: z.record(z.string(), z.unknown()).optional(),
    'hyperbolic-quantized': z.record(z.string(), z.unknown()).optional(),
    inception: z.record(z.string(), z.unknown()).optional(),
    inceptron: z.record(z.string(), z.unknown()).optional(),
    'inferact-vllm': z.record(z.string(), z.unknown()).optional(),
    'inference-net': z.record(z.string(), z.unknown()).optional(),
    infermatic: z.record(z.string(), z.unknown()).optional(),
    inflection: z.record(z.string(), z.unknown()).optional(),
    inocloud: z.record(z.string(), z.unknown()).optional(),
    'io-net': z.record(z.string(), z.unknown()).optional(),
    ionstream: z.record(z.string(), z.unknown()).optional(),
    klusterai: z.record(z.string(), z.unknown()).optional(),
    krea: z.record(z.string(), z.unknown()).optional(),
    kt: z.record(z.string(), z.unknown()).optional(),
    lambda: z.record(z.string(), z.unknown()).optional(),
    langchain: z.record(z.string(), z.unknown()).optional(),
    lepton: z.record(z.string(), z.unknown()).optional(),
    liquid: z.record(z.string(), z.unknown()).optional(),
    lynn: z.record(z.string(), z.unknown()).optional(),
    'lynn-private': z.record(z.string(), z.unknown()).optional(),
    makora: z.record(z.string(), z.unknown()).optional(),
    mancer: z.record(z.string(), z.unknown()).optional(),
    'mancer-old': z.record(z.string(), z.unknown()).optional(),
    mara: z.record(z.string(), z.unknown()).optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    minimax: z.record(z.string(), z.unknown()).optional(),
    mistral: z.record(z.string(), z.unknown()).optional(),
    modal: z.record(z.string(), z.unknown()).optional(),
    modelrun: z.record(z.string(), z.unknown()).optional(),
    modular: z.record(z.string(), z.unknown()).optional(),
    moonshotai: z.record(z.string(), z.unknown()).optional(),
    morph: z.record(z.string(), z.unknown()).optional(),
    ncompass: z.record(z.string(), z.unknown()).optional(),
    'near-ai': z.record(z.string(), z.unknown()).optional(),
    nebius: z.record(z.string(), z.unknown()).optional(),
    'nex-agi': z.record(z.string(), z.unknown()).optional(),
    nextbit: z.record(z.string(), z.unknown()).optional(),
    nineteen: z.record(z.string(), z.unknown()).optional(),
    novita: z.record(z.string(), z.unknown()).optional(),
    nvidia: z.record(z.string(), z.unknown()).optional(),
    octoai: z.record(z.string(), z.unknown()).optional(),
    ollama: z.record(z.string(), z.unknown()).optional(),
    'open-inference': z.record(z.string(), z.unknown()).optional(),
    openai: z.record(z.string(), z.unknown()).optional(),
    parallel: z.record(z.string(), z.unknown()).optional(),
    parasail: z.record(z.string(), z.unknown()).optional(),
    'pareto-alpha': z.record(z.string(), z.unknown()).optional(),
    'pareto-inference': z.record(z.string(), z.unknown()).optional(),
    'particle-ai': z.record(z.string(), z.unknown()).optional(),
    'pearl-research': z.record(z.string(), z.unknown()).optional(),
    perceptron: z.record(z.string(), z.unknown()).optional(),
    perplexity: z.record(z.string(), z.unknown()).optional(),
    phala: z.record(z.string(), z.unknown()).optional(),
    poolside: z.record(z.string(), z.unknown()).optional(),
    primalabs: z.record(z.string(), z.unknown()).optional(),
    primeintellect: z.record(z.string(), z.unknown()).optional(),
    quiver: z.record(z.string(), z.unknown()).optional(),
    recraft: z.record(z.string(), z.unknown()).optional(),
    recursal: z.record(z.string(), z.unknown()).optional(),
    recursive: z.record(z.string(), z.unknown()).optional(),
    reflection: z.record(z.string(), z.unknown()).optional(),
    reka: z.record(z.string(), z.unknown()).optional(),
    relace: z.record(z.string(), z.unknown()).optional(),
    replicate: z.record(z.string(), z.unknown()).optional(),
    respan: z.record(z.string(), z.unknown()).optional(),
    river: z.record(z.string(), z.unknown()).optional(),
    runway: z.record(z.string(), z.unknown()).optional(),
    'sail-research': z.record(z.string(), z.unknown()).optional(),
    sakana: z.record(z.string(), z.unknown()).optional(),
    'sakana-ai': z.record(z.string(), z.unknown()).optional(),
    sambanova: z.record(z.string(), z.unknown()).optional(),
    'sambanova-cloaked': z.record(z.string(), z.unknown()).optional(),
    scaledown: z.record(z.string(), z.unknown()).optional(),
    seed: z.record(z.string(), z.unknown()).optional(),
    'sf-compute': z.record(z.string(), z.unknown()).optional(),
    siliconflow: z.record(z.string(), z.unknown()).optional(),
    sourceful: z.record(z.string(), z.unknown()).optional(),
    speechify: z.record(z.string(), z.unknown()).optional(),
    stealth: z.record(z.string(), z.unknown()).optional(),
    stepfun: z.record(z.string(), z.unknown()).optional(),
    streamlake: z.record(z.string(), z.unknown()).optional(),
    switchpoint: z.record(z.string(), z.unknown()).optional(),
    targon: z.record(z.string(), z.unknown()).optional(),
    tencent: z.record(z.string(), z.unknown()).optional(),
    tenstorrent: z.record(z.string(), z.unknown()).optional(),
    thinkingmachines: z.record(z.string(), z.unknown()).optional(),
    together: z.record(z.string(), z.unknown()).optional(),
    'together-lite': z.record(z.string(), z.unknown()).optional(),
    typesafe: z.record(z.string(), z.unknown()).optional(),
    ubicloud: z.record(z.string(), z.unknown()).optional(),
    unbiased: z.record(z.string(), z.unknown()).optional(),
    upstage: z.record(z.string(), z.unknown()).optional(),
    venice: z.record(z.string(), z.unknown()).optional(),
    voyageai: z.record(z.string(), z.unknown()).optional(),
    wafer: z.record(z.string(), z.unknown()).optional(),
    wandb: z.record(z.string(), z.unknown()).optional(),
    'wandb-legacy': z.record(z.string(), z.unknown()).optional(),
    xai: z.record(z.string(), z.unknown()).optional(),
    xiaomi: z.record(z.string(), z.unknown()).optional(),
    'z-ai': z.record(z.string(), z.unknown()).optional()
});

/**
 * Error data for ProviderOverloadedResponse
 */
export const zProviderOverloadedResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Provider Overloaded - Provider is temporarily overloaded
 */
export const zProviderOverloadedResponse = z.object({
    error: zProviderOverloadedResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Details of a provider response for a generation attempt
 */
export const zProviderResponse = z.object({
    endpoint_id: z.string().optional(),
    id: z.string().optional(),
    is_byok: z.boolean().optional(),
    latency: z.number().optional(),
    model_permaslug: z.string().optional(),
    provider_name: z.union([
        z.enum([
            'Atoma',
            'Cent-ML',
            'CrofAI',
            'Enfer',
            'GoPomelo',
            'HuggingFace',
            'Hyperbolic',
            'Hyperbolic 2',
            'InoCloud',
            'Kluster',
            'Lambda',
            'Lepton',
            'Lynn 2',
            'Lynn',
            'Mancer',
            'Modal',
            'NCompass',
            'Nineteen',
            'OctoAI',
            'Recursal',
            'Reflection',
            'Replicate',
            'SambaNova 2',
            'SF Compute',
            'Targon',
            'Together 2',
            'Ubicloud',
            '01.AI',
            'AkashML',
            'AI21',
            'AionLabs',
            'Alibaba',
            'Ambient',
            'Ant Digital',
            'Baidu',
            'Amazon Bedrock',
            'Amazon Nova',
            'Anthropic',
            'AnyScale',
            'Arcee AI',
            'AssemblyAI',
            'AtlasCloud',
            'Avian',
            'Azure',
            'BaseTen',
            'BytePlus',
            'Black Forest Labs',
            'Celeris',
            'Cerebras',
            'Chutes',
            'Cirrascale',
            'Claude Platform on AWS',
            'Clarifai',
            'Cloudflare',
            'Cohere',
            'CoreWeave',
            'Cosine',
            'Crucible',
            'Crusoe',
            'Darkbloom',
            'Databricks',
            'Decart',
            'Deepgram',
            'DeepInfra',
            'DeepSeek',
            'DekaLLM',
            'DigitalOcean',
            'Doubleword',
            'ElevenLabs',
            'Fal',
            'Featherless',
            'Fireworks',
            'Fish Audio',
            'Friendli',
            'GMICloud',
            'Google',
            'Google AI Studio',
            'Groq',
            'HeyGen',
            'Inception',
            'Inceptron',
            'InferenceNet',
            'Ionstream',
            'Infermatic',
            'Io Net',
            'Inferact vLLM',
            'Inflection',
            'KT',
            'LangChain',
            'Liquid',
            'Makora',
            'Mara',
            'Mancer 2',
            'Meta',
            'Minimax',
            'ModelRun',
            'Mistral',
            'Modular',
            'Moonshot AI',
            'Morph',
            'VoyageAI by MongoDB',
            'TypeSafe',
            'Near AI',
            'Nebius',
            'Nex AGI',
            'NextBit',
            'Novita',
            'Nvidia',
            'Ollama',
            'OpenAI',
            'OpenInference',
            'Parallel',
            'Parasail',
            'ParetoAlpha',
            'Pareto Inference',
            'Particle AI',
            'Pearl Research',
            'Poolside',
            'PrimaLabs',
            'PrimeIntellect',
            'Perceptron',
            'Perplexity',
            'Phala',
            'Recraft',
            'Recursive',
            'Reka',
            'Relace',
            'Respan',
            'River',
            'Sail Research',
            'Sakana AI',
            'SambaNova',
            'ScaleDown',
            'Seed',
            'SiliconFlow',
            'Sourceful',
            'Speechify',
            'StepFun',
            'Stealth',
            'StreamLake',
            'Switchpoint',
            'Tencent',
            'Tenstorrent',
            'Thinking Machines',
            'Together',
            'Unbiased',
            'Upstage',
            'Venice',
            'Wafer',
            'WandB',
            'Quiver',
            'Krea',
            'Runway',
            'Xiaomi',
            'xAI',
            'Z.AI',
            'FakeProvider'
        ]),
        z.string()
    ]).optional(),
    routed_service_tier: z.union([
        z.enum([
            'flex',
            'priority',
            'ultrafast'
        ]),
        z.string()
    ]).optional(),
    status: z.int().nullable()
});

/**
 * Generation response
 */
export const zGenerationResponse = z.object({
    data: z.object({
        api_type: z.union([
            z.enum([
                'completions',
                'embeddings',
                'rerank',
                'decisions',
                'extractions',
                'video',
                'tts',
                'stt',
                'image',
                'tools_invoke',
                'realtime'
            ]),
            z.string()
        ]).nullable(),
        app_id: z.int().nullable(),
        billed_duration_ms: z.int().nullish(),
        cache_discount: z.number().nullable(),
        cancelled: z.boolean().nullable(),
        created_at: z.string(),
        data_region: z.union([
            z.enum([
                'global',
                'europe',
                'us'
            ]),
            z.string()
        ]),
        external_user: z.string().nullable(),
        finish_reason: z.string().nullable(),
        generation_time: z.number().nullable(),
        http_referer: z.string().nullable(),
        id: z.string(),
        is_byok: z.boolean(),
        latency: z.number().nullable(),
        model: z.string(),
        moderation_latency: z.number().nullable(),
        native_finish_reason: z.string().nullable(),
        native_tokens_cached: z.int().nullable(),
        native_tokens_completion: z.int().nullable(),
        native_tokens_completion_images: z.int().nullable(),
        native_tokens_prompt: z.int().nullable(),
        native_tokens_reasoning: z.int().nullable(),
        num_fetches: z.int().nullable(),
        num_input_audio_prompt: z.int().nullable(),
        num_media_completion: z.int().nullable(),
        num_media_prompt: z.int().nullable(),
        num_search_results: z.int().nullable(),
        origin: z.string(),
        preset_id: z.string().nullable(),
        provider_name: z.string().nullable(),
        provider_responses: z.array(zProviderResponse).nullable(),
        request_id: z.string().nullish(),
        response_cache_source_id: z.string().nullish(),
        router: z.string().nullable(),
        service_tier: z.string().nullable(),
        session_id: z.string().nullish(),
        streamed: z.boolean().nullable(),
        tokens_completion: z.int().nullable(),
        tokens_prompt: z.int().nullable(),
        total_cost: z.number(),
        upstream_id: z.string().nullable(),
        upstream_inference_cost: z.number().nullable(),
        usage: z.number(),
        user_agent: z.string().nullable(),
        web_search_engine: z.string().nullable(),
        workspace_id: z.string().nullable()
    })
});

/**
 * The provider sorting strategy (price, throughput, latency)
 */
export const zProviderSort = z.enum([
    'price',
    'throughput',
    'latency',
    'exacto'
]);

/**
 * The provider sorting strategy (price, throughput, latency)
 */
export const zProviderSortConfig = z.object({
    by: z.enum([
        'price',
        'throughput',
        'latency',
        'exacto'
    ]).nullish(),
    partition: z.enum(['model', 'none']).nullish()
});

/**
 * Provider routing preferences and provider-specific passthrough configuration.
 */
export const zImageGenerationProviderPreferences = z.object({
    allow_fallbacks: z.boolean().nullish(),
    data_collection: z.enum(['deny', 'allow']).nullish(),
    ignore: z.array(z.union([zProviderName, z.string()])).nullish(),
    only: z.array(z.union([zProviderName, z.string()])).nullish(),
    options: zProviderOptions.optional(),
    order: z.array(z.union([zProviderName, z.string()])).nullish(),
    sort: z.union([
        zProviderSort,
        zProviderSortConfig
    ]).nullish(),
    zdr: z.boolean().nullish()
});

/**
 * Pricing information for the model
 */
export const zPublicPricing = z.object({
    audio: z.string().optional(),
    audio_output: z.string().optional(),
    completion: z.string(),
    discount: z.number().optional(),
    image: z.string().optional(),
    image_output: z.string().optional(),
    image_token: z.string().optional(),
    input_audio_cache: z.string().optional(),
    input_cache_read: z.string().optional(),
    input_cache_write: z.string().optional(),
    input_cache_write_1h: z.string().optional(),
    internal_reasoning: z.string().optional(),
    overrides: z.array(zPricingOverride).optional(),
    prompt: z.string(),
    request: z.string().optional(),
    web_search: z.string().optional()
});

/**
 * The service tier this endpoint sells, or null for a standard endpoint. The same value whether the provider selects the tier with a request parameter or with a dedicated model id. Always the canonical tier: priority covers the fast request alias and the turbo, highspeed, and prime provider model-id spellings, none of which this field reports.
 */
export const zPublicServiceTier = z.union([
    z.enum([
        'flex',
        'priority',
        'ultrafast'
    ]),
    z.string()
]).nullable();

export const zQuantization = z.union([
    z.enum([
        'int4',
        'int8',
        'fp4',
        'mxfp4',
        'nvfp4',
        'fp6',
        'fp8',
        'mxfp8',
        'fp16',
        'bf16',
        'fp32',
        'unknown'
    ]),
    z.string()
]);

/**
 * When multiple model providers are available, optionally indicate your routing preference.
 */
export const zProviderPreferences = z.strictObject({
    allow_fallbacks: z.boolean().nullish(),
    data_collection: z.enum(['deny', 'allow']).nullish(),
    enforce_distillable_text: z.boolean().nullish(),
    ignore: z.array(z.union([zProviderName, z.string()])).nullish(),
    max_price: z.object({
        audio: z.string().optional(),
        completion: z.string().optional(),
        image: z.string().optional(),
        prompt: z.string().optional(),
        request: z.string().optional()
    }).optional(),
    only: z.array(z.union([zProviderName, z.string()])).nullish(),
    options: zProviderOptions.optional(),
    order: z.array(z.union([zProviderName, z.string()])).nullish(),
    preferred_max_latency: zPreferredMaxLatency.optional(),
    preferred_min_throughput: zPreferredMinThroughput.optional(),
    quantizations: z.array(zQuantization).nullish(),
    require_parameters: z.boolean().nullish(),
    sort: z.union([
        zProviderSort,
        zProviderSortConfig
    ]).nullish(),
    tee: z.boolean().nullish(),
    zdr: z.boolean().nullish()
}).nullable();

/**
 * A parameter that accepts any value within an inclusive numeric range.
 */
export const zRangeCapability = z.object({
    max: z.number(),
    max_pixels: z.int().optional(),
    min: z.number(),
    min_edge: z.int().optional(),
    type: z.union([
        z.enum(['range']),
        z.string()
    ])
});

/**
 * A typed descriptor for one supported request parameter.
 */
export const zCapabilityDescriptor = z.discriminatedUnion('type', [
    zEnumCapability.extend({ type: z.literal('enum') }),
    zRangeCapability.extend({ type: z.literal('range') }),
    zBooleanCapability.extend({ type: z.literal('boolean') })
]);

/**
 * Controls which reasoning is available to the model. `auto` uses the model default (same as omitting); `all_turns` includes reasoning from earlier turns passed in input; `current_turn` limits to the current turn only. Only supported by OpenAI GPT-5.6 and newer.
 */
export const zReasoningContext = z.union([
    z.enum([
        'auto',
        'all_turns',
        'current_turn'
    ]),
    z.string()
]).nullable();

/**
 * Event emitted when reasoning text delta is streamed
 */
export const zReasoningDeltaEvent = zBaseReasoningDeltaEvent.and(z.record(z.string(), z.unknown()));

/**
 * Reasoning detail encrypted schema
 */
export const zReasoningDetailEncrypted = z.object({
    data: z.string(),
    format: z.string().nullish(),
    id: z.string().nullish(),
    index: z.int().optional(),
    type: z.union([
        z.enum(['reasoning.encrypted']),
        z.string()
    ])
});

/**
 * Record of an OpenRouter server-tool invocation (e.g. openrouter:fusion), carried in reasoning_details so a prior tool call can be rehydrated into a later turn of the same conversation.
 */
export const zReasoningDetailServerToolCall = z.object({
    arguments: z.string(),
    format: z.string().nullish(),
    id: z.string().nullish(),
    index: z.int().optional(),
    result: z.string(),
    tool_call_id: z.string().nullish(),
    tool_name: z.string(),
    type: z.union([
        z.enum(['reasoning.server_tool_call']),
        z.string()
    ])
});

/**
 * Reasoning detail summary schema
 */
export const zReasoningDetailSummary = z.object({
    format: z.string().nullish(),
    id: z.string().nullish(),
    index: z.int().optional(),
    summary: z.string(),
    type: z.union([
        z.enum(['reasoning.summary']),
        z.string()
    ])
});

/**
 * Reasoning detail text schema
 */
export const zReasoningDetailText = z.object({
    format: z.string().nullish(),
    id: z.string().nullish(),
    index: z.int().optional(),
    signature: z.string().nullish(),
    text: z.string().nullish(),
    type: z.union([
        z.enum(['reasoning.text']),
        z.string()
    ])
});

/**
 * Reasoning detail union schema
 */
export const zReasoningDetailUnion = z.discriminatedUnion('type', [
    zReasoningDetailSummary.extend({ type: z.literal('reasoning.summary') }),
    zReasoningDetailEncrypted.extend({ type: z.literal('reasoning.encrypted') }),
    zReasoningDetailText.extend({ type: z.literal('reasoning.text') }),
    zReasoningDetailServerToolCall.extend({ type: z.literal('reasoning.server_tool_call') })
]);

/**
 * Reasoning details for extended thinking models
 */
export const zChatReasoningDetails = z.array(zReasoningDetailUnion);

/**
 * Assistant message for requests and responses
 */
export const zChatAssistantMessage = z.object({
    audio: zChatAudioOutput.optional(),
    content: z.union([
        z.string(),
        z.array(zChatContentItems)
    ]).nullish(),
    images: zChatAssistantImages.optional(),
    model: z.string().optional(),
    name: z.string().optional(),
    reasoning: z.string().nullish(),
    reasoning_details: zChatReasoningDetails.optional(),
    refusal: z.string().nullish(),
    role: z.union([
        z.enum(['assistant']),
        z.string()
    ]),
    tool_calls: z.array(zChatToolCall).optional()
});

/**
 * Chat completion choice
 */
export const zChatChoice = z.object({
    finish_reason: zChatFinishReasonEnum,
    index: z.int(),
    logprobs: zChatTokenLogprobs.optional(),
    message: zChatAssistantMessage
});

/**
 * Chat completion message with role-based discrimination
 */
export const zChatMessages = z.discriminatedUnion('role', [
    zChatSystemMessage.extend({ role: z.literal('system') }),
    zChatUserMessage.extend({ role: z.literal('user') }),
    zChatDeveloperMessage.extend({ role: z.literal('developer') }),
    zChatAssistantMessage.extend({ role: z.literal('assistant') }),
    zChatToolMessage.extend({ role: z.literal('tool') })
]);

/**
 * Reasoning details for extended thinking models
 */
export const zChatStreamReasoningDetails = z.array(zReasoningDetailUnion);

/**
 * Delta changes in streaming response
 */
export const zChatStreamDelta = z.object({
    audio: zChatAudioOutput.optional(),
    content: z.string().nullish(),
    reasoning: z.string().nullish(),
    reasoning_details: zChatStreamReasoningDetails.optional(),
    refusal: z.string().nullish(),
    role: z.union([
        z.enum(['assistant']),
        z.string()
    ]).optional(),
    tool_calls: z.array(zChatStreamToolCall).optional()
});

/**
 * Streaming completion choice chunk
 */
export const zChatStreamChoice = z.object({
    delta: zChatStreamDelta,
    finish_reason: zChatFinishReasonEnum,
    index: z.int(),
    logprobs: zChatTokenLogprobs.optional()
});

/**
 * Event emitted when reasoning text streaming is complete
 */
export const zReasoningDoneEvent = zBaseReasoningDoneEvent.and(z.record(z.string(), z.unknown()));

export const zReasoningEffort = z.union([
    z.enum([
        'max',
        'xhigh',
        'high',
        'medium',
        'low',
        'minimal',
        'none'
    ]),
    z.string()
]).nullable();

/**
 * Reasoning effort configuration. Omitted for non-reasoning models and dynamic router models.
 */
export const zModelReasoning = z.object({
    default_effort: zReasoningEffort.optional(),
    default_enabled: z.boolean().optional(),
    mandatory: z.boolean(),
    supported_efforts: z.array(zReasoningEffort).nullish(),
    supports_max_tokens: z.boolean().optional()
});

/**
 * Selects the reasoning mode. `standard` is the default; `pro` engages deeper reasoning on models that support it, billed at standard token rates. Only supported by OpenAI GPT-5.6 and newer.
 */
export const zReasoningMode = z.union([
    z.enum(['standard', 'pro']),
    z.string()
]).nullable();

export const zReasoningSummaryText = z.object({
    text: z.string(),
    type: z.union([
        z.enum(['summary_text']),
        z.string()
    ])
});

/**
 * Event emitted when a reasoning summary part is added
 */
export const zBaseReasoningSummaryPartAddedEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    part: zReasoningSummaryText,
    sequence_number: z.int(),
    summary_index: z.int(),
    type: z.union([
        z.enum(['response.reasoning_summary_part.added']),
        z.string()
    ])
});

/**
 * Event emitted when a reasoning summary part is complete
 */
export const zBaseReasoningSummaryPartDoneEvent = z.object({
    item_id: z.string(),
    output_index: z.int(),
    part: zReasoningSummaryText,
    sequence_number: z.int(),
    summary_index: z.int(),
    type: z.union([
        z.enum(['response.reasoning_summary_part.done']),
        z.string()
    ])
});

/**
 * Event emitted when a reasoning summary part is added
 */
export const zReasoningSummaryPartAddedEvent = zBaseReasoningSummaryPartAddedEvent.and(z.record(z.string(), z.unknown()));

/**
 * Event emitted when a reasoning summary part is complete
 */
export const zReasoningSummaryPartDoneEvent = zBaseReasoningSummaryPartDoneEvent.and(z.record(z.string(), z.unknown()));

/**
 * Event emitted when reasoning summary text delta is streamed
 */
export const zReasoningSummaryTextDeltaEvent = zBaseReasoningSummaryTextDeltaEvent.and(z.record(z.string(), z.unknown()));

/**
 * Event emitted when reasoning summary text streaming is complete
 */
export const zReasoningSummaryTextDoneEvent = zBaseReasoningSummaryTextDoneEvent.and(z.record(z.string(), z.unknown()));

export const zReasoningSummaryVerbosity = z.union([
    z.enum([
        'auto',
        'concise',
        'detailed'
    ]),
    z.string()
]).nullable();

export const zBaseReasoningConfig = z.object({
    context: zReasoningContext.optional(),
    effort: zReasoningEffort.optional(),
    mode: zReasoningMode.optional(),
    summary: zReasoningSummaryVerbosity.optional()
}).nullable();

/**
 * Configuration for reasoning mode in the response
 */
export const zReasoningConfig = zBaseReasoningConfig.and(z.object({
    enabled: z.boolean().nullish(),
    max_tokens: z.int().nullish()
})).nullable();

export const zReasoningTextContent = z.object({
    text: z.string(),
    type: z.union([
        z.enum(['reasoning_text']),
        z.string()
    ])
});

export const zOutputItemReasoning = z.object({
    content: z.array(zReasoningTextContent).optional(),
    encrypted_content: z.string().nullish(),
    id: z.string(),
    status: z.union([
        z.union([
            z.enum(['completed']),
            z.string()
        ]),
        z.union([
            z.enum(['incomplete']),
            z.string()
        ]),
        z.union([
            z.enum(['in_progress']),
            z.string()
        ])
    ]).optional(),
    summary: z.array(zReasoningSummaryText),
    type: z.union([
        z.enum(['reasoning']),
        z.string()
    ])
});

/**
 * An output item containing reasoning
 */
export const zOutputReasoningItem = zOutputItemReasoning.and(z.object({
    content: z.array(zReasoningTextContent).nullish(),
    signature: z.string().nullish()
}));

/**
 * Reasoning output item with signature extension
 */
export const zReasoningItem = zOutputItemReasoning.and(z.object({
    content: z.array(zReasoningTextContent).nullish(),
    format: z.string().nullish(),
    signature: z.string().nullish()
}));

/**
 * Event emitted when a refusal delta is streamed
 */
export const zRefusalDeltaEvent = zBaseRefusalDeltaEvent.and(z.record(z.string(), z.unknown()));

/**
 * Event emitted when refusal streaming is complete
 */
export const zRefusalDoneEvent = zBaseRefusalDoneEvent.and(z.record(z.string(), z.unknown()));

/**
 * Metadata key-value pairs for the request. Keys must be ≤64 characters and cannot contain brackets. Values must be ≤512 characters. Maximum 16 pairs allowed.
 */
export const zRequestMetadata = z.record(z.string(), z.string().max(512)).nullable();

/**
 * Error data for RequestTimeoutResponse
 */
export const zRequestTimeoutResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Request Timeout - Operation exceeded time limit
 */
export const zRequestTimeoutResponse = z.object({
    error: zRequestTimeoutResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

export const zRerank = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

export const zResponseHealingPlugin = z.object({
    enabled: z.boolean().optional(),
    id: z.enum(['response-healing'])
});

export const zResponseIncludesEnum = z.enum([
    'file_search_call.results',
    'message.input_image.image_url',
    'computer_call_output.output.image_url',
    'reasoning.encrypted_content',
    'output.encrypted_content',
    'code_interpreter_call.outputs',
    'web_search_call.results',
    'web_search_call.action.sources'
]);

/**
 * Error data for ResponsesBadRequestResponse
 */
export const zResponsesBadRequestResponseErrorData = z.object({
    code: z.union([
        z.int(),
        z.string()
    ]),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Bad Request - Invalid request parameters or malformed input. Request-shape validation failures carry a Responses API string code (e.g. `invalid_prompt`) with details in the top-level `metadata`; all other failures carry the integer HTTP status.
 */
export const zResponsesBadRequestResponse = z.object({
    error: zResponsesBadRequestResponseErrorData,
    metadata: z.record(z.string(), z.string()).nullish(),
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * A server-side context management entry. With `compaction`, the provider compacts the conversation once input exceeds `compact_threshold` and returns a `compaction` output item; pass that item back in `input` on later turns.
 */
export const zResponsesContextManagement = z.object({
    compact_threshold: z.int().nullish(),
    type: z.string()
});

/**
 * Error information returned from the API
 */
export const zResponsesErrorField = z.object({
    code: z.union([
        z.enum([
            'server_error',
            'rate_limit_exceeded',
            'invalid_prompt',
            'vector_store_timeout',
            'invalid_image',
            'invalid_image_format',
            'invalid_base64_image',
            'invalid_image_url',
            'image_too_large',
            'image_too_small',
            'image_parse_error',
            'image_content_policy_violation',
            'invalid_image_mode',
            'image_file_too_large',
            'unsupported_image_media_type',
            'empty_image_file',
            'failed_to_download_image',
            'image_file_not_found',
            'bio_policy',
            'cyber_policy',
            'misalignment_policy_violation',
            'data_residency_mismatch',
            'flex_unavailable',
            'permission_denied'
        ]),
        z.string()
    ]),
    message: z.string()
}).nullable();

/**
 * One input item the upstream provider changed before inference, e.g. a replayed reasoning item removed because the conversation before it was edited.
 */
export const zResponsesInputTransformation = z.object({
    action: z.string(),
    id: z.string(),
    reason: z.string(),
    type: z.string()
});

export const zRouterAttempt = z.object({
    model: z.string(),
    provider: z.string(),
    status: z.int()
});

export const zRouterParams = z.object({
    quality_floor: z.number().optional(),
    throughput_floor: z.number().optional(),
    version_group: z.string().optional()
});

export const zRoutingStrategy = z.union([
    z.enum([
        'direct',
        'auto',
        'free',
        'latest',
        'alias',
        'fallback',
        'pareto',
        'bodybuilder',
        'fusion'
    ]),
    z.string()
]);

export const zOpenRouterMetadata = z.object({
    attempt: z.int(),
    attempts: z.array(zRouterAttempt).optional(),
    endpoints: zEndpointsMetadata,
    generation_time: z.int().optional(),
    is_byok: z.boolean(),
    params: zRouterParams.optional(),
    pipeline: z.array(zPipelineStage).optional(),
    region: z.string().nullable(),
    requested: z.string(),
    strategy: zRoutingStrategy,
    summary: z.string()
});

/**
 * Error event in the stream
 */
export const zMessagesErrorEvent = z.object({
    error: z.object({
        error_type: zApiErrorType.optional(),
        message: z.string(),
        type: z.string()
    }),
    openrouter_metadata: zOpenRouterMetadata.optional(),
    type: z.union([
        z.enum(['error']),
        z.string()
    ])
});

/**
 * Non-streaming response from the Anthropic Messages API with OpenRouter extensions
 */
export const zMessagesResult = zBaseMessagesResult.and(z.object({
    context_management: z.object({
        applied_edits: z.array(z.object({
            type: z.string()
        }))
    }).nullish(),
    openrouter_metadata: zOpenRouterMetadata.optional(),
    provider: z.string().optional(),
    safeguard_results: z.array(zAnthropicSafeguardResult).nullish(),
    usage: zAnthropicUsage.and(z.object({
        cost: z.number().nullish(),
        cost_details: zCostDetails.optional(),
        deferred_tools_details: z.object({
            completion_tokens: z.int(),
            prompt_tokens: z.int(),
            total_tokens: z.int(),
            turns: z.int().gt(0)
        }).optional(),
        is_byok: z.boolean().optional(),
        iterations: z.array(zAnthropicUsageIteration).optional(),
        server_tool_use: zOrAnthropicServerToolUsage.optional(),
        service_tier: z.string().nullish(),
        speed: zAnthropicSpeed.optional()
    })).optional()
}));

/**
 * Event sent when the message is complete
 */
export const zMessagesStopEvent = z.object({
    openrouter_metadata: zOpenRouterMetadata.optional(),
    type: z.union([
        z.enum(['message_stop']),
        z.string()
    ])
});

/**
 * Union of all possible streaming events
 */
export const zMessagesStreamEvents = z.discriminatedUnion('type', [
    zMessagesStartEvent.extend({ type: z.literal('message_start') }),
    zMessagesDeltaEvent.extend({ type: z.literal('message_delta') }),
    zMessagesStopEvent.extend({ type: z.literal('message_stop') }),
    zMessagesContentBlockStartEvent.extend({ type: z.literal('content_block_start') }),
    zMessagesContentBlockDeltaEvent.extend({ type: z.literal('content_block_delta') }),
    zMessagesContentBlockStopEvent.extend({ type: z.literal('content_block_stop') }),
    zMessagesPingEvent.extend({ type: z.literal('ping') }),
    zMessagesErrorEvent.extend({ type: z.literal('error') })
]);

export const zMessagesStreamingResponse = z.object({
    data: zMessagesStreamEvents,
    event: z.string()
});

export const zStt = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

/**
 * A detected entity, returned when the provider runs entity detection
 */
export const zSttEntity = z.object({
    end_char: z.int(),
    start_char: z.int(),
    text: z.string(),
    type: z.string()
});

/**
 * Inline base64 audio input for speech-to-text
 */
export const zSttInlineInputAudio = z.strictObject({
    data: z.string(),
    format: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9+._-]{0,15}$/)
});

/**
 * A timestamped transcript segment, returned when response_format is verbose_json
 */
export const zSttSegment = z.object({
    avg_logprob: z.number().optional(),
    channel: z.int().optional(),
    compression_ratio: z.number().optional(),
    end: z.number(),
    id: z.int(),
    no_speech_prob: z.number().optional(),
    seek: z.int().optional(),
    speaker: z.int().optional(),
    speaker_label: z.string().optional(),
    start: z.number(),
    temperature: z.number().optional(),
    text: z.string(),
    tokens: z.array(z.int()).optional()
});

/**
 * A timestamp detail level for verbose_json transcription responses.
 */
export const zSttTimestampGranularity = z.enum(['word', 'segment']);

/**
 * Audio input fetched by the provider from a URL
 */
export const zSttUrlInputAudio = z.strictObject({
    format: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9+._-]{0,15}$/).optional(),
    url: z.url().max(8000)
});

/**
 * Audio to transcribe: inline base64 bytes, or a URL the provider downloads directly.
 */
export const zSttInputAudio = z.union([
    zSttInlineInputAudio,
    zSttUrlInputAudio
]);

/**
 * Aggregated usage statistics for the request
 */
export const zSttUsage = z.object({
    cost: z.number().optional(),
    input_tokens: z.int().optional(),
    output_tokens: z.int().optional(),
    seconds: z.number().optional(),
    total_tokens: z.int().optional()
});

/**
 * A timestamped word, returned when the provider includes word-level timestamps
 */
export const zSttWord = z.object({
    channel: z.int().optional(),
    confidence: z.number().optional(),
    end: z.number(),
    speaker: z.int().optional(),
    speaker_label: z.string().optional(),
    start: z.number(),
    type: z.union([
        z.enum(['word', 'audio_event']),
        z.string()
    ]).optional(),
    word: z.string()
});

/**
 * STT response containing transcribed text and optional usage statistics
 */
export const zSttResponse = z.object({
    confidence: z.number().optional(),
    duration: z.number().optional(),
    entities: z.array(zSttEntity).optional(),
    language: z.string().optional(),
    language_confidence: z.number().optional(),
    segments: z.array(zSttSegment).optional(),
    task: z.string().optional(),
    text: z.string(),
    usage: zSttUsage.optional(),
    words: z.array(zSttWord).optional()
});

/**
 * Size of the search context for web search tools
 */
export const zSearchContextSizeEnum = z.union([
    z.enum([
        'low',
        'medium',
        'high'
    ]),
    z.string()
]);

/**
 * Configuration for the openrouter:experimental__search_models server tool
 */
export const zSearchModelsServerToolConfig = z.object({
    max_results: z.int().optional()
});

/**
 * OpenRouter built-in server tool: searches and filters AI models available on OpenRouter
 */
export const zChatSearchModelsServerTool = z.object({
    parameters: zSearchModelsServerToolConfig.optional(),
    type: z.enum(['openrouter:experimental__search_models'])
});

/**
 * OpenRouter built-in server tool: searches and filters AI models available on OpenRouter
 */
export const zMessagesSearchModelsServerTool = z.object({
    parameters: zSearchModelsServerToolConfig.optional(),
    type: z.enum(['openrouter:experimental__search_models'])
});

/**
 * OpenRouter built-in server tool: searches and filters AI models available on OpenRouter
 */
export const zSearchModelsServerToolOpenRouter = z.object({
    parameters: zSearchModelsServerToolConfig.optional(),
    type: z.enum(['openrouter:experimental__search_models'])
});

/**
 * How much context to retrieve per result. Applies to Exa, Parallel, and Perplexity engines; ignored with native provider search and Firecrawl. For Exa, pins a fixed per-result character cap (low=5,000, medium=15,000, high=30,000); when omitted, Exa picks an adaptive size per query and document (typically ~2,000–4,000 characters per result). For Parallel, controls the total characters across all results; when omitted, Parallel uses its own default size. For Perplexity, maps directly to the Search API's native search_context_size parameter. Overridden by `max_characters` when both are set.
 */
export const zSearchQualityLevel = z.enum([
    'low',
    'medium',
    'high'
]);

/**
 * Usage for server-side tool execution (e.g., web search)
 */
export const zServerToolUseDetails = z.object({
    tool_calls_executed: z.int().nullish(),
    tool_calls_requested: z.int().nullish(),
    web_search_requests: z.int().nullish()
}).nullable();

/**
 * Token usage statistics
 */
export const zChatUsage = z.object({
    completion_tokens: z.int(),
    completion_tokens_details: z.object({
        accepted_prediction_tokens: z.int().nullish(),
        audio_tokens: z.int().nullish(),
        reasoning_tokens: z.int().nullish(),
        rejected_prediction_tokens: z.int().nullish()
    }).nullish(),
    cost: z.number().nullish(),
    cost_details: zCostDetails.optional(),
    deferred_tools_details: zDeferredToolsDetails.optional(),
    is_byok: z.boolean().optional(),
    prompt_tokens: z.int(),
    prompt_tokens_details: z.object({
        audio_tokens: z.int().optional(),
        cache_write_tokens: z.int().optional(),
        cached_tokens: z.int().optional(),
        video_tokens: z.int().optional()
    }).nullish(),
    server_tool_use_details: zServerToolUseDetails.optional(),
    total_tokens: z.int()
});

/**
 * Chat completion response
 */
export const zChatResult = z.object({
    alignment: zAlignment.optional(),
    choices: z.array(zChatChoice),
    created: z.int(),
    id: z.string(),
    model: z.string(),
    object: z.union([
        z.enum(['chat.completion']),
        z.string()
    ]),
    openrouter_metadata: zOpenRouterMetadata.optional(),
    safeguard_results: z.array(zArmorSafeguardResult).optional(),
    service_tier: z.string().nullish(),
    system_fingerprint: z.string().nullable(),
    usage: zChatUsage.optional()
});

/**
 * Streaming chat completion chunk
 */
export const zChatStreamChunk = z.object({
    alignment: zAlignment.optional(),
    choices: z.array(zChatStreamChoice),
    created: z.int(),
    error: z.object({
        code: z.int().min(-2147483648, { error: 'Invalid value: Expected int32 to be >= -2147483648' }).max(2147483647, { error: 'Invalid value: Expected int32 to be <= 2147483647' }),
        message: z.string(),
        metadata: z.object({
            error_type: zApiErrorType,
            provider_code: z.string().optional()
        }).optional()
    }).optional(),
    id: z.string(),
    model: z.string(),
    object: z.union([
        z.enum(['chat.completion.chunk']),
        z.string()
    ]),
    openrouter_metadata: zOpenRouterMetadata.optional(),
    safeguard_results: z.array(zArmorSafeguardResult).optional(),
    service_tier: z.string().nullish(),
    system_fingerprint: z.string().optional(),
    usage: zChatUsage.optional()
});

export const zChatStreamingResponse = z.object({
    data: zChatStreamChunk
});

export const zServiceTier = z.union([
    z.enum([
        'auto',
        'default',
        'flex',
        'priority',
        'scale',
        'ultrafast'
    ]),
    z.string()
]).nullable();

/**
 * Error data for ServiceUnavailableResponse
 */
export const zServiceUnavailableResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Service Unavailable - Service temporarily unavailable
 */
export const zServiceUnavailableResponse = z.object({
    error: zServiceUnavailableResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Captured stdout and stderr for one command of a shell call, with its exit or timeout outcome.
 */
export const zShellCallOutputContent = z.object({
    outcome: z.union([
        z.object({
            exit_code: z.int(),
            type: z.union([
                z.enum(['exit']),
                z.string()
            ])
        }),
        z.object({
            type: z.union([
                z.enum(['timeout']),
                z.string()
            ])
        })
    ]),
    stderr: z.string(),
    stdout: z.string()
});

/**
 * An openrouter:shell server tool output item
 */
export const zOutputShellServerToolItem = z.object({
    action: z.object({
        commands: z.array(z.string()),
        max_output_length: z.int().nullish(),
        timeout_ms: z.int().nullish()
    }).optional(),
    arguments: z.string().nullish(),
    call_id: z.string().nullish(),
    container_id: z.string().optional(),
    error: z.string().optional(),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.union([
            z.enum(['container_file_citation']),
            z.string()
        ])
    })).optional(),
    id: z.string().optional(),
    output: z.array(zShellCallOutputContent).optional(),
    status: zFailableToolCallStatus,
    type: z.union([
        z.enum(['openrouter:shell']),
        z.string()
    ])
});

/**
 * Status of a shell call or its output.
 */
export const zShellCallStatus = z.union([
    z.enum([
        'in_progress',
        'completed',
        'incomplete'
    ]),
    z.string()
]);

/**
 * A native `shell_call` output item matching OpenAI's Responses API shape. Emitted for the sandbox-backed `shell` tool.
 */
export const zOutputShellCallItem = z.object({
    action: z.object({
        commands: z.array(z.string()),
        max_output_length: z.int().nullable(),
        timeout_ms: z.int().nullable()
    }).optional(),
    arguments: z.string().nullish(),
    call_id: z.string(),
    id: z.string(),
    status: zShellCallStatus,
    type: z.union([
        z.enum(['shell_call']),
        z.string()
    ])
});

/**
 * A native `shell_call_output` item matching OpenAI's Responses API shape. Carries per-command stdout, stderr, and the exit/timeout outcome. A sandbox failure terminates the item as `incomplete` with `error` set.
 */
export const zOutputShellCallOutputItem = z.object({
    call_id: z.string(),
    container_id: z.string().optional(),
    error: z.string().optional(),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.union([
            z.enum(['container_file_citation']),
            z.string()
        ])
    })).optional(),
    id: z.string(),
    max_output_length: z.int().nullish(),
    output: z.array(zShellCallOutputContent),
    status: zShellCallStatus,
    type: z.union([
        z.enum(['shell_call_output']),
        z.string()
    ])
});

/**
 * Shell tool configuration
 */
export const zShellServerTool = z.object({
    type: z.union([
        z.enum(['shell']),
        z.string()
    ])
});

/**
 * Which shell engine to use. "openrouter" runs commands server-side in the OpenRouter sandbox. "auto" (default) keeps the provider's native hosted shell when available (OpenAI); on other providers the call is routed to the OpenRouter sandbox.
 */
export const zShellServerToolEngine = z.enum(['auto', 'openrouter']);

/**
 * Server-side execution environment for the shell tool. Only container-backed environments are supported; "local" shells are not.
 */
export const zShellServerToolEnvironment = z.discriminatedUnion('type', [
    zContainerAutoEnvironment.extend({ type: z.literal('container_auto') }),
    zContainerReferenceEnvironment.extend({ type: z.literal('container_reference') })
]);

/**
 * Configuration for the openrouter:shell server tool
 */
export const zShellServerToolConfig = z.object({
    engine: zShellServerToolEngine.optional(),
    environment: zShellServerToolEnvironment.optional()
});

/**
 * OpenRouter built-in server tool: runs shell commands server-side in a sandboxed container (a sandbox-backed clone of OpenAI's hosted shell tool)
 */
export const zShellServerToolOpenRouter = z.object({
    parameters: zShellServerToolConfig.optional(),
    type: z.enum(['openrouter:shell'])
});

export const zSpeechEnumParameter = z.object({
    type: z.union([
        z.enum(['enum']),
        z.string()
    ]),
    values: z.array(z.string())
});

/**
 * Reference audio input object
 */
export const zSpeechInputReferenceAudioInput = z.object({
    data: z.string().min(1).max(20971520).optional(),
    format: z.string().optional(),
    url: z.url().max(2048).optional()
});

/**
 * Reference audio input for stateless voice cloning. Up to three parts per request; the Nth audio part is addressable from `input` as `@AudioN` on providers that support multiple references.
 */
export const zSpeechInputReferenceAudio = z.object({
    input_audio: zSpeechInputReferenceAudioInput,
    type: z.enum(['input_audio'])
});

/**
 * Reference image input object
 */
export const zSpeechInputReferenceImageInput = z.object({
    url: z.string().min(1).max(20971520)
});

/**
 * Reference image. On its own it describes the desired voice (voice design); alongside an `input_audio` part it is a scene image describing the setting the cloned voice speaks in. At most one per request. Only routed to endpoints that support image references.
 */
export const zSpeechInputReferenceImage = z.object({
    image_url: zSpeechInputReferenceImageInput,
    type: z.enum(['image_url'])
});

/**
 * Transcript of an `input_audio` part
 */
export const zSpeechInputReferenceText = z.object({
    text: z.string().max(10000),
    type: z.enum(['text'])
});

/**
 * Reference video input object
 */
export const zSpeechInputReferenceVideoInput = z.object({
    url: z.string().min(1).max(2048)
});

/**
 * Reference video the generated audio is made for (sound and voice matched to the footage, same length as the clip). At most one per request; it may come with one to three `input_audio` parts (voices for the footage, with `input` giving the words they speak) but never with an `image_url` part. Only routed to endpoints that support video references, which bill at their video rate.
 */
export const zSpeechInputReferenceVideo = z.object({
    type: z.enum(['video_url']),
    video_url: zSpeechInputReferenceVideoInput
});

/**
 * Reference content part for stateless voice cloning or voice design
 */
export const zSpeechInputReference = z.discriminatedUnion('type', [
    zSpeechInputReferenceAudio.extend({ type: z.literal('input_audio') }),
    zSpeechInputReferenceText.extend({ type: z.literal('text') }),
    zSpeechInputReferenceImage.extend({ type: z.literal('image_url') }),
    zSpeechInputReferenceVideo.extend({ type: z.literal('video_url') })
]);

/**
 * The accepted `speed` range. Absent: the provider documents no range; some providers still forward `speed`.
 */
export const zSpeechRangeParameter = z.object({
    max: z.number(),
    min: z.number(),
    type: z.union([
        z.enum(['range']),
        z.string()
    ])
});

export const zSpeechReferenceCount = z.object({
    max: z.int().optional(),
    min: z.int(),
    type: z.union([
        z.enum(['integer']),
        z.string()
    ])
});

/**
 * An input the model accepts. `audio` and `image` are `input_references` for voice cloning and voice design, and `audio` is also the clip `separate_tracks` splits; `video` is a reference video the generated audio is made for.
 */
export const zSpeechInputModality = z.union([
    z.object({
        turns: z.union([
            z.enum(['required', 'optional']),
            z.string()
        ]).optional(),
        type: z.union([
            z.enum(['text']),
            z.string()
        ])
    }),
    z.object({
        supported_inputs: z.object({
            references: zSpeechReferenceCount
        }),
        type: z.union([
            z.enum(['audio']),
            z.string()
        ])
    }),
    z.object({
        supported_inputs: z.object({
            audio: z.union([
                z.enum(['required', 'excluded']),
                z.string()
            ]).optional(),
            references: zSpeechReferenceCount
        }),
        type: z.union([
            z.enum(['image']),
            z.string()
        ])
    }),
    z.object({
        supported_inputs: z.object({
            references: zSpeechReferenceCount
        }),
        type: z.union([
            z.enum(['video']),
            z.string()
        ])
    })
]);

export const zSpeechTurn = z.object({
    instructions: z.string().optional(),
    text: z.string(),
    voice: z.string().min(1).optional()
});

/**
 * Text to synthesize, or a list of turns for multi-speaker input. Each turn has its own text, voice, and instructions. Multi-speaker input is supported by Gemini TTS models, by Fish Audio models other than S1, and by Speechify dialogue models.
 */
export const zSpeechInput = z.union([
    z.string(),
    z.array(zSpeechTurn).min(1)
]);

export const zSpeechUnknownParameter = z.object({
    type: z.union([
        z.enum(['unknown']),
        z.string()
    ])
});

/**
 * `enum` lists the documented voices in `values`; some providers also accept voice IDs not listed there (custom or cloned voices). `unknown` means the field is accepted but no voices are listed.
 */
export const zSpeechVoiceParameter = z.object({
    references: z.union([
        z.enum(['excluded']),
        z.string()
    ]).optional(),
    type: z.union([
        z.enum(['enum', 'unknown']),
        z.string()
    ]),
    values: z.array(z.string()).optional()
});

export const zSpeechSupportedParameters = z.object({
    instructions: zSpeechUnknownParameter.optional(),
    response_format: zSpeechEnumParameter.optional(),
    separate_tracks: zSpeechUnknownParameter.optional(),
    speed: zSpeechRangeParameter.optional(),
    stream_format: zSpeechEnumParameter.optional(),
    timestamp_granularities: zSpeechEnumParameter.optional(),
    voice: zSpeechVoiceParameter.optional()
});

export const zSpeechOutputModality = z.object({
    languages: z.array(z.string()).optional(),
    supported_parameters: zSpeechSupportedParameters,
    type: z.union([
        z.enum(['speech']),
        z.string()
    ])
});

/**
 * One endpoint serving a speech model, with the inputs and parameters it accepts.
 */
export const zSpeechModelEndpoint = z.object({
    input_modalities: z.array(zSpeechInputModality),
    output_modalities: z.array(zSpeechOutputModality),
    provider_name: z.string(),
    provider_slug: z.string()
});

/**
 * A text-to-speech model. Its members are the envelope of its endpoints': enums are unioned and ranges widened, so a value inside a range may be accepted by no single endpoint. Each record in `endpoints` lists exactly what that endpoint accepts.
 */
export const zSpeechModelResponse = z.object({
    created: z.int(),
    description: z.string(),
    endpoints: z.array(zSpeechModelEndpoint),
    id: z.string(),
    input_modalities: z.array(zSpeechInputModality),
    name: z.string(),
    output_modalities: z.array(zSpeechOutputModality)
});

/**
 * List of text-to-speech models, each with its endpoints.
 */
export const zSpeechModelsListResponse = z.object({
    data: z.array(zSpeechModelResponse)
});

/**
 * Stop when the upstream model emits this finish reason (e.g. `length`).
 */
export const zStopServerToolsWhenFinishReasonIs = z.object({
    reason: z.string().min(1),
    type: z.enum(['finish_reason_is'])
});

/**
 * Stop after a tool with this name has been called.
 */
export const zStopServerToolsWhenHasToolCall = z.object({
    tool_name: z.string().min(1),
    type: z.enum(['has_tool_call'])
});

/**
 * Stop once cumulative cost across the loop exceeds this dollar threshold.
 */
export const zStopServerToolsWhenMaxCost = z.object({
    max_cost_in_dollars: z.number(),
    type: z.enum(['max_cost'])
});

/**
 * Stop once cumulative token usage across the loop exceeds this threshold.
 */
export const zStopServerToolsWhenMaxTokensUsed = z.object({
    max_tokens: z.int(),
    type: z.enum(['max_tokens_used'])
});

/**
 * Stop after the agent loop has executed this many steps.
 */
export const zStopServerToolsWhenStepCountIs = z.object({
    step_count: z.int(),
    type: z.enum(['step_count_is'])
});

/**
 * A single condition that, when met, halts the server-tool agent loop.
 */
export const zStopServerToolsWhenCondition = z.discriminatedUnion('type', [
    zStopServerToolsWhenStepCountIs.extend({ type: z.literal('step_count_is') }),
    zStopServerToolsWhenHasToolCall.extend({ type: z.literal('has_tool_call') }),
    zStopServerToolsWhenMaxTokensUsed.extend({ type: z.literal('max_tokens_used') }),
    zStopServerToolsWhenMaxCost.extend({ type: z.literal('max_cost') }),
    zStopServerToolsWhenFinishReasonIs.extend({ type: z.literal('finish_reason_is') })
]);

/**
 * Stop conditions for the server-tool agent loop. Any condition firing halts the loop (OR logic). When set, this overrides `max_tool_calls`. When a condition fires while the model is still emitting tool calls, the pending tool calls are executed and one final turn is made with tool calls disabled so the response ends with a natural-language answer instead of an unfinished tool call.
 */
export const zStopServerToolsWhen = z.array(zStopServerToolsWhenCondition).min(1);

export const zStoredPromptTemplate = z.object({
    id: z.string(),
    variables: z.record(z.string(), z.union([
        z.string(),
        zInputText,
        zInputImage,
        zInputFile
    ])).nullish()
}).nullable();

/**
 * Alternative token with its log probability
 */
export const zStreamLogprobTopLogprob = zOpenResponsesTopLogprobs.and(z.record(z.string(), z.unknown()));

/**
 * Log probability information for a token
 */
export const zStreamLogprob = zOpenResponsesLogProbs.and(z.object({
    top_logprobs: z.array(zStreamLogprobTopLogprob).optional()
}));

/**
 * A tool made available to the subagent. Only OpenRouter server tools (e.g. openrouter:web_search) are supported; function tools are rejected because the worker has no way to execute them. The subagent tool may not list itself.
 */
export const zSubagentNestedTool = z.object({
    parameters: z.record(z.string(), z.unknown()).optional(),
    type: z.string()
});

/**
 * Reasoning configuration forwarded to the subagent call. Use this to control reasoning effort and token budget for models that support extended thinking.
 */
export const zSubagentReasoning = z.object({
    effort: z.enum([
        'max',
        'xhigh',
        'high',
        'medium',
        'low',
        'minimal',
        'none'
    ]).optional(),
    max_tokens: z.int().optional()
});

/**
 * Configuration for one openrouter:subagent server tool entry.
 */
export const zSubagentServerToolConfig = z.object({
    inherit_functions: z.boolean().optional(),
    inherited_function_names: z.array(z.string().min(1)).optional(),
    instructions: z.string().optional(),
    max_completion_tokens: z.int().optional(),
    max_tool_calls: z.int().gte(1).lte(25).optional(),
    model: z.string().optional(),
    name: z.string().min(1).max(64).regex(/^[a-zA-Z0-9 _-]+$/).optional(),
    reasoning: zSubagentReasoning.optional(),
    temperature: z.number().optional(),
    tools: z.array(zSubagentNestedTool).optional()
});

/**
 * OpenRouter built-in server tool: delegates self-contained tasks to a smaller, cheaper, faster worker model (any OpenRouter model) mid-generation and returns its outcome. The worker may run as a sub-agent with its own tools.
 */
export const zSubagentServerToolOpenRouter = z.object({
    parameters: zSubagentServerToolConfig.optional(),
    type: z.enum(['openrouter:subagent'])
});

/**
 * Union of supported parameters across every endpoint of this model. Coarse discovery aid; the definitive per-endpoint set is behind the endpoints URL.
 */
export const zSupportedParameters = z.record(z.string(), zCapabilityDescriptor);

/**
 * A single image model in the discovery listing.
 */
export const zImageModelListItem = z.object({
    architecture: zImageModelArchitecture,
    created: z.int(),
    description: z.string(),
    endpoints: z.string(),
    id: z.string(),
    input_modalities: z.array(zModelInputModalityV2).min(1).optional(),
    name: z.string(),
    output_modalities: z.array(zModelOutputModalityV2).min(1).optional(),
    supported_parameters: zSupportedParameters,
    supports_streaming: z.boolean()
});

/**
 * List of image generation models.
 */
export const zImageModelsListResponse = z.object({
    data: z.array(zImageModelListItem)
});

export const zSwitchyardRouterPlugin = z.object({
    algorithm: z.enum([
        'capability',
        'stage',
        'auto',
        'random',
        'composite',
        'passthrough'
    ]).optional(),
    id: z.enum(['switchyard-router']),
    judge_model: z.string().min(1).optional()
});

export const zTts = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

/**
 * Text output configuration including format and verbosity
 */
export const zTextConfig = z.object({
    format: zFormats.optional(),
    verbosity: z.union([
        z.enum([
            'high',
            'low',
            'medium'
        ]),
        z.string()
    ]).nullish()
});

/**
 * Event emitted when a text delta is streamed
 */
export const zTextDeltaEvent = zBaseTextDeltaEvent.and(z.object({
    logprobs: z.array(zStreamLogprob).optional()
}));

/**
 * Event emitted when text streaming is complete
 */
export const zTextDoneEvent = zBaseTextDoneEvent.and(z.object({
    logprobs: z.array(zStreamLogprob).optional()
}));

/**
 * Text output configuration including format and verbosity
 */
export const zTextExtendedConfig = zTextConfig.and(z.object({
    verbosity: z.union([
        z.enum([
            'low',
            'medium',
            'high',
            'xhigh',
            'max'
        ]),
        z.string()
    ]).nullish()
}));

export const zTextGeneration = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

export const zThreeDGeneration = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

/**
 * Error data for TooManyRequestsResponse
 */
export const zTooManyRequestsResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Too Many Requests - Rate limit exceeded
 */
export const zTooManyRequestsResponse = z.object({
    error: zTooManyRequestsResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

export const zToolCallStatus = z.union([
    z.enum([
        'in_progress',
        'completed',
        'incomplete'
    ]),
    z.string()
]);

/**
 * A call to a custom (freeform-grammar) tool created by the model — distinct from `function_call`. Used for tools like Codex CLI's `apply_patch` whose payload is opaque text rather than JSON arguments.
 */
export const zCustomToolCallItem = z.object({
    async: z.boolean().nullish(),
    call_id: z.string(),
    id: z.string().nullish(),
    input: z.string(),
    name: z.string(),
    namespace: z.string().nullish(),
    status: zToolCallStatus.nullish(),
    type: z.enum(['custom_tool_call'])
});

/**
 * A function call initiated by the model
 */
export const zFunctionCallItem = z.object({
    arguments: z.string(),
    async: z.boolean().nullish(),
    call_id: z.string(),
    id: z.string().nullish(),
    name: z.string(),
    namespace: z.string().nullish(),
    status: zToolCallStatus.nullish(),
    subagent_id: z.string().nullish(),
    subagent_items: z.array(z.object({
        type: z.string()
    })).nullish(),
    type: z.enum(['function_call'])
});

/**
 * A local shell command execution call
 */
export const zLocalShellCallItem = z.object({
    action: z.object({
        command: z.array(z.string()),
        env: z.record(z.string(), z.string()),
        timeout_ms: z.int().nullish(),
        type: z.enum(['exec']),
        user: z.string().nullish(),
        working_directory: z.string().nullish()
    }),
    call_id: z.string(),
    id: z.string(),
    status: zToolCallStatus,
    type: z.enum(['local_shell_call'])
});

/**
 * Output from a local shell command execution
 */
export const zLocalShellCallOutputItem = z.object({
    id: z.string(),
    output: z.string(),
    status: zToolCallStatus.nullish(),
    type: z.enum(['local_shell_call_output'])
});

export const zOpenAiResponseFunctionToolCall = z.object({
    arguments: z.string(),
    async: z.boolean().optional(),
    call_id: z.string(),
    id: z.string().optional(),
    name: z.string(),
    namespace: z.string().optional(),
    status: zToolCallStatus.optional(),
    subagent_id: z.string().optional(),
    subagent_items: z.array(z.object({
        type: z.string()
    })).optional(),
    type: z.union([
        z.enum(['function_call']),
        z.string()
    ])
});

export const zOpenAiResponseFunctionToolCallOutput = z.object({
    call_id: z.string(),
    id: z.string().nullish(),
    output: z.union([
        z.string(),
        z.array(z.union([
            zInputText,
            zInputImage,
            zInputFile
        ]))
    ]),
    status: zToolCallStatus.nullish(),
    type: z.union([
        z.enum(['function_call_output']),
        z.string()
    ])
});

/**
 * The output from a function call execution
 */
export const zFunctionCallOutputItem = zOpenAiResponseFunctionToolCallOutput.and(z.object({
    output: z.union([
        z.string(),
        z.array(z.union([
            zInputText,
            zInputImage.and(z.record(z.string(), z.unknown())),
            zInputFile
        ]))
    ]).optional()
}));

/**
 * An openrouter:browser_use server tool output item
 */
export const zOutputBrowserUseServerToolItem = z.object({
    action: z.string().optional(),
    id: z.string().optional(),
    screenshotB64: z.string().optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['openrouter:browser_use']),
        z.string()
    ])
});

/**
 * An openrouter:code_interpreter server tool output item
 */
export const zOutputCodeInterpreterServerToolItem = z.object({
    code: z.string().optional(),
    exitCode: z.int().optional(),
    id: z.string().optional(),
    language: z.string().optional(),
    status: zToolCallStatus,
    stderr: z.string().optional(),
    stdout: z.string().optional(),
    type: z.union([
        z.enum(['openrouter:code_interpreter']),
        z.string()
    ])
});

/**
 * An openrouter:file_search server tool output item
 */
export const zOutputFileSearchServerToolItem = z.object({
    id: z.string().optional(),
    queries: z.array(z.string()).optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['openrouter:file_search']),
        z.string()
    ])
});

/**
 * An openrouter:files server tool output item
 */
export const zOutputFilesServerToolItem = z.object({
    arguments: z.string().nullish(),
    call_id: z.string().nullish(),
    error: z.string().optional(),
    file_id: z.string().optional(),
    filename: z.string().optional(),
    id: z.string().optional(),
    operation: z.string().optional(),
    result: z.string().optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['openrouter:files']),
        z.string()
    ])
});

/**
 * An openrouter:fusion server tool output item
 */
export const zOutputFusionServerToolItem = z.object({
    analysis: zFusionAnalysisResult.optional(),
    error: z.string().optional(),
    failed_models: z.array(z.object({
        error: z.string(),
        model: z.string(),
        status_code: z.int().optional()
    })).optional(),
    failure_reason: z.string().optional(),
    id: z.string().optional(),
    responses: z.array(z.object({
        content: z.string().optional(),
        model: z.string()
    })).optional(),
    sources: z.array(zFusionSource).optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['openrouter:fusion']),
        z.string()
    ])
});

/**
 * An openrouter:memory server tool output item
 */
export const zOutputMemoryServerToolItem = z.object({
    action: z.union([
        z.enum([
            'read',
            'write',
            'delete'
        ]),
        z.string()
    ]).optional(),
    id: z.string().optional(),
    key: z.string().optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['openrouter:memory']),
        z.string()
    ]),
    value: z.unknown().optional()
});

/**
 * An openrouter:text_editor server tool output item
 */
export const zOutputTextEditorServerToolItem = z.object({
    command: z.union([
        z.enum([
            'view',
            'create',
            'str_replace',
            'insert'
        ]),
        z.string()
    ]).optional(),
    filePath: z.string().optional(),
    id: z.string().optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['openrouter:text_editor']),
        z.string()
    ])
});

/**
 * A call the model made to a `tool_search` tool declared with `"execution": "client"`. The client runs the search and replays this item with a `tool_search_output` item.
 */
export const zOutputToolSearchCallItem = z.object({
    arguments: z.unknown().optional(),
    call_id: z.string(),
    execution: z.union([
        z.enum(['client']),
        z.string()
    ]),
    id: z.string().optional(),
    status: zToolCallStatus,
    type: z.union([
        z.enum(['tool_search_call']),
        z.string()
    ])
});

/**
 * An openrouter:web_fetch server tool output item
 */
export const zOutputWebFetchServerToolItem = z.object({
    content: z.string().optional(),
    error: z.string().optional(),
    httpStatus: z.int().optional(),
    id: z.string().optional(),
    retrieved_at: z.string().optional(),
    status: zToolCallStatus,
    title: z.string().optional(),
    type: z.union([
        z.enum(['openrouter:web_fetch']),
        z.string()
    ]),
    url: z.string().optional()
});

/**
 * A shell command execution call (newer variant)
 */
export const zShellCallItem = z.object({
    action: z.object({
        commands: z.array(z.string()),
        max_output_length: z.int().nullish(),
        timeout_ms: z.int().nullish()
    }),
    arguments: z.string().nullish(),
    call_id: z.string(),
    environment: z.unknown().optional(),
    id: z.string().nullish(),
    status: zToolCallStatus.nullish(),
    type: z.enum(['shell_call'])
});

/**
 * Output from a shell command execution (newer variant)
 */
export const zShellCallOutputItem = z.object({
    call_id: z.string(),
    container_id: z.string().optional(),
    error: z.string().optional(),
    files: z.array(z.object({
        container_id: z.string(),
        end_index: z.int(),
        file_id: z.string(),
        filename: z.string(),
        start_index: z.int(),
        type: z.enum(['container_file_citation'])
    })).optional(),
    id: z.string().nullish(),
    max_output_length: z.int().nullish(),
    output: z.array(zShellCallOutputContent),
    status: zToolCallStatus.nullish(),
    type: z.enum(['shell_call_output'])
});

/**
 * Constrains the model to a pre-defined set of allowed tools
 */
export const zToolChoiceAllowed = z.object({
    mode: z.union([
        z.union([
            z.enum(['auto']),
            z.string()
        ]),
        z.union([
            z.enum(['required']),
            z.string()
        ])
    ]),
    tools: z.array(z.record(z.string(), z.unknown())),
    type: z.union([
        z.enum(['allowed_tools']),
        z.string()
    ])
});

/**
 * Forces a call to the named MCP server; `name` narrows it to one of its tools
 */
export const zToolChoiceMcp = z.object({
    name: z.string().nullish(),
    server_label: z.string(),
    type: z.union([
        z.enum(['mcp']),
        z.string()
    ])
});

export const zOpenAiResponsesToolChoice = z.union([
    z.union([
        z.enum(['auto']),
        z.string()
    ]),
    z.union([
        z.enum(['none']),
        z.string()
    ]),
    z.union([
        z.enum(['required']),
        z.string()
    ]),
    z.object({
        name: z.string(),
        type: z.union([
            z.enum(['function']),
            z.string()
        ])
    }),
    z.object({
        type: z.union([
            z.union([
                z.enum(['web_search_preview_2025_03_11']),
                z.string()
            ]),
            z.union([
                z.enum(['web_search_preview']),
                z.string()
            ])
        ])
    }),
    zToolChoiceAllowed,
    z.object({
        type: z.union([
            z.enum(['apply_patch']),
            z.string()
        ])
    }),
    z.object({
        type: z.union([
            z.enum(['shell']),
            z.string()
        ])
    }),
    zToolChoiceMcp
]);

/**
 * Per-variant `tool_choice` support. `tool_choice` in `supported_parameters` only says the parameter is accepted; these flags say which of its values passed testing.
 */
export const zToolChoiceSupport = z.object({
    auto: z.boolean(),
    function: z.boolean(),
    none: z.boolean(),
    required: z.boolean()
});

/**
 * A tool search call the client executed
 */
export const zToolSearchCallItem = z.object({
    arguments: z.unknown().optional(),
    call_id: z.string(),
    execution: z.enum(['server', 'client']),
    id: z.string().nullish(),
    status: z.enum([
        'in_progress',
        'completed',
        'incomplete'
    ]).nullish(),
    type: z.enum(['tool_search_call'])
});

/**
 * Configuration for the openrouter:tool_search server tool
 */
export const zToolSearchServerToolConfig = z.object({
    max_results: z.int().optional()
});

/**
 * OpenRouter built-in server tool: finds tools marked `defer_loading` and makes them callable
 */
export const zToolSearchServerTool = z.object({
    parameters: zToolSearchServerToolConfig.optional(),
    type: z.enum(['openrouter:tool_search'])
});

/**
 * Information about the top provider for this model
 */
export const zTopProviderInfo = z.object({
    context_length: z.int().nullish(),
    is_moderated: z.boolean(),
    max_completion_tokens: z.int().nullish()
});

/**
 * Information about an AI model available on OpenRouter
 */
export const zModel = z.object({
    alias_target: zModelAliasTarget.optional(),
    architecture: zModelArchitecture,
    benchmarks: zModelBenchmarks.optional(),
    canonical_slug: z.string(),
    context_length: z.int().nullable(),
    created: z.int(),
    default_parameters: zDefaultParameters,
    description: z.string().optional(),
    endpoints: z.array(z.string()),
    expiration_date: z.string().nullish(),
    hugging_face_id: z.string().nullish(),
    id: z.string(),
    is_open_weight: z.boolean().optional(),
    knowledge_cutoff: z.string().nullish(),
    links: zModelLinks,
    name: z.string(),
    per_request_limits: zPerRequestLimits,
    pricing: zPublicPricing,
    reasoning: zModelReasoning.optional(),
    supported_parameters: z.array(zParameter),
    supported_voices: z.array(z.string()).nullable(),
    top_provider: zTopProviderInfo
});

/**
 * An embeddings model available on OpenRouter
 */
export const zEmbeddingsModel = zModel.and(z.object({
    input_modalities: z.array(zModelInputModalityV2).min(1).optional(),
    output_modalities: z.array(zModelOutputModalityV2).min(1).optional()
}));

/**
 * Single model response
 */
export const zModelResponse = z.object({
    data: zModel
});

/**
 * List of available models
 */
export const zModelsListResponseData = z.array(zModel);

/**
 * List of available models
 */
export const zModelsListResponse = z.object({
    data: zModelsListResponseData,
    links: z.object({
        next: z.string().nullable()
    }),
    total_count: z.int()
});

/**
 * List of embeddings models available through the embeddings API
 */
export const zEmbeddingsModelsListResponse = zModelsListResponse.and(z.object({
    data: z.array(zEmbeddingsModel).optional()
}));

/**
 * Information about an AI model available on OpenRouter
 */
export const zRerankModel = zModel.and(z.object({
    input_modalities: z.array(zModelInputModalityV2).min(1).optional(),
    output_modalities: z.array(zModelOutputModalityV2).min(1).optional()
}));

/**
 * List of available rerank models
 */
export const zRerankModelsListResponse = zModelsListResponse.and(z.object({
    data: z.array(zRerankModel).optional()
}));

/**
 * Metadata for observability and tracing. Known keys (trace_id, trace_name, span_name, generation_name, parent_span_id) have special handling. Additional keys are passed through as custom metadata to configured broadcast destinations.
 */
export const zTraceConfig = z.object({
    generation_name: z.string().optional(),
    parent_span_id: z.string().optional(),
    span_name: z.string().optional(),
    trace_id: z.string().optional(),
    trace_name: z.string().optional()
});

export const zDecisionsRequest = z.object({
    assets: z.record(z.string(), zDecisionsImageAsset).optional(),
    model: z.string(),
    provider: zProviderPreferences.optional(),
    questions: z.record(z.string(), z.discriminatedUnion('type', [
        zDecisionsNoulQuestion.extend({ type: z.literal('noul') }),
        zDecisionsChoiceQuestion.extend({ type: z.literal('choice') }),
        zDecisionsScoreQuestion.extend({ type: z.literal('score') }),
        zDecisionsBoxQuestion.extend({ type: z.literal('box') })
    ])),
    session_id: z.string().max(256).optional(),
    state: z.union([
        z.string(),
        z.record(z.string(), z.unknown()),
        z.array(z.unknown())
    ]),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional()
});

export const zExtractionsRequest = z.strictObject({
    assets: z.record(z.string(), zExtractionAsset).optional(),
    fields: z.record(z.string(), z.discriminatedUnion('type', [
        zExtractionTextField.extend({ type: z.literal('text') }),
        zExtractionNumberField.extend({ type: z.literal('number') }),
        zExtractionDateField.extend({ type: z.literal('date') }),
        zExtractionTimeField.extend({ type: z.literal('time') }),
        zExtractionDatetimeField.extend({ type: z.literal('datetime') }),
        zExtractionDurationField.extend({ type: z.literal('duration') }),
        zExtractionListField.extend({ type: z.literal('list') }),
        zExtractionEstimateField.extend({ type: z.literal('estimate') }),
        zExtractionForecastField.extend({ type: z.literal('forecast') })
    ])),
    model: z.string(),
    provider: zProviderPreferences.optional(),
    reference_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    session_id: z.string().max(256).optional(),
    state: z.string().optional().default(''),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional()
});

/**
 * Image generation request input
 */
export const zImageGenerationRequest = z.object({
    aspect_ratio: z.enum([
        '1:1',
        '1:2',
        '1:3',
        '1:4',
        '1:8',
        '2:1',
        '2:3',
        '3:1',
        '2.35:1',
        '3:2',
        '3:4',
        '4:1',
        '4:3',
        '4:5',
        '5:2',
        '5:4',
        '5:7',
        '7:5',
        '8:1',
        '9:16',
        '16:9',
        '9:19.5',
        '19.5:9',
        '9:20',
        '20:9',
        '9:21',
        '21:9',
        'auto'
    ]).optional(),
    background: z.enum([
        'auto',
        'transparent',
        'opaque'
    ]).optional(),
    frame_count: z.int().optional(),
    frame_duration_ms: z.int().optional(),
    input_references: z.array(zContentPartImage).max(16).optional(),
    markup: zContentPartImage.and(z.record(z.string(), z.unknown())).optional(),
    model: z.string(),
    n: z.int().optional(),
    output_compression: z.int().optional(),
    output_format: z.enum([
        'png',
        'jpeg',
        'webp',
        'svg',
        'gif'
    ]).optional(),
    prompt: z.string().min(1).optional(),
    provider: zImageGenerationProviderPreferences.optional(),
    quality: z.enum([
        'auto',
        'low',
        'medium',
        'high',
        'xhigh',
        'max'
    ]).optional(),
    resolution: z.enum([
        '512',
        '768',
        '1K',
        '1.5K',
        '2K',
        '2.5K',
        '3.5K',
        '4K',
        '8K'
    ]).optional(),
    response_format: z.enum(['b64_json', 'url']).optional(),
    seed: z.int().optional(),
    session_id: z.string().max(256).optional(),
    size: z.string().optional(),
    stream: z.boolean().optional(),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional()
});

/**
 * Speech-to-text request input. Accepts a JSON body with input_audio containing base64-encoded audio or a URL the provider downloads.
 */
export const zSttRequest = z.object({
    diarize: z.boolean().optional(),
    input_audio: zSttInputAudio,
    keyterms: z.array(z.string().min(1).max(100)).max(1000).optional(),
    language: z.string().optional(),
    model: z.string(),
    prompt: z.string().optional(),
    provider: z.object({
        allow_fallbacks: z.boolean().nullish(),
        data_collection: z.enum(['deny', 'allow']).nullish(),
        ignore: z.array(z.union([zProviderName, z.string()])).nullish(),
        only: z.array(z.union([zProviderName, z.string()])).nullish(),
        options: zProviderOptions.optional(),
        order: z.array(z.union([zProviderName, z.string()])).nullish(),
        zdr: z.boolean().nullish()
    }).optional(),
    response_format: z.enum(['json', 'verbose_json']).optional(),
    session_id: z.string().max(256).optional(),
    temperature: z.number().optional(),
    timestamp_granularities: z.array(zSttTimestampGranularity).optional(),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional()
});

/**
 * Text-to-speech request input
 */
export const zSpeechRequest = z.object({
    input: zSpeechInput,
    input_references: z.array(zSpeechInputReference).optional(),
    instructions: z.string().optional(),
    model: z.string(),
    output_delivery: z.enum(['stream', 'url']).optional(),
    provider: z.object({
        allow_fallbacks: z.boolean().nullish(),
        data_collection: z.enum(['deny', 'allow']).nullish(),
        ignore: z.array(z.union([zProviderName, z.string()])).nullish(),
        only: z.array(z.union([zProviderName, z.string()])).nullish(),
        options: zProviderOptions.optional(),
        order: z.array(z.union([zProviderName, z.string()])).nullish(),
        zdr: z.boolean().nullish()
    }).optional(),
    response_format: z.enum([
        'mp3',
        'pcm',
        'wav'
    ]).optional(),
    separate_tracks: z.boolean().optional(),
    session_id: z.string().max(256).optional(),
    speed: z.number().optional(),
    stream_format: z.enum(['audio', 'sse']).optional(),
    timestamp_granularities: z.array(z.enum(['word', 'character'])).optional(),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional(),
    voice: z.string().min(1).optional()
});

/**
 * An endpoint that serves a speech-to-text model, with its own members.
 */
export const zTranscriptionModelEndpoint = z.object({
    input_modalities: z.array(zModelInputModalityV2).min(1),
    output_modalities: z.array(zModelOutputModalityV2).min(1),
    provider_name: z.string(),
    provider_slug: z.string()
});

/**
 * A speech-to-text model: its endpoints' members widened across endpoints, plus each endpoint with its own.
 */
export const zTranscriptionModel = z.object({
    created: z.int(),
    description: z.string(),
    endpoints: z.array(zTranscriptionModelEndpoint).min(1),
    id: z.string(),
    input_modalities: z.array(zModelInputModalityV2).min(1),
    name: z.string(),
    output_modalities: z.array(zModelOutputModalityV2).min(1)
});

export const zTranscriptionModelsListResponse = z.object({
    data: z.array(zTranscriptionModel)
});

export const zTruncation = z.union([
    z.enum(['auto', 'disabled']),
    z.string()
]).nullable();

export const zUrlCitation = z.object({
    content: z.string().optional(),
    end_index: z.int(),
    start_index: z.int(),
    title: z.string(),
    type: z.union([
        z.enum(['url_citation']),
        z.string()
    ]),
    uncited: z.literal(true).optional(),
    url: z.string()
});

export const zOpenAiResponsesAnnotation = z.union([
    zFileCitation,
    zUrlCitation,
    zFilePath
]);

/**
 * Event emitted when a text annotation is added to output
 */
export const zBaseAnnotationAddedEvent = z.object({
    annotation: zOpenAiResponsesAnnotation,
    annotation_index: z.int(),
    content_index: z.int(),
    item_id: z.string(),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.output_text.annotation.added']),
        z.string()
    ])
});

/**
 * Event emitted when a text annotation is added to output
 */
export const zAnnotationAddedEvent = zBaseAnnotationAddedEvent.and(z.record(z.string(), z.unknown()));

export const zResponseOutputText = z.object({
    annotations: z.array(zOpenAiResponsesAnnotation).optional(),
    logprobs: z.array(z.object({
        bytes: z.array(z.int()),
        logprob: z.number(),
        token: z.string(),
        top_logprobs: z.array(z.object({
            bytes: z.array(z.int()),
            logprob: z.number(),
            token: z.string()
        }))
    })).optional(),
    text: z.string(),
    type: z.union([
        z.enum(['output_text']),
        z.string()
    ])
});

/**
 * Event emitted when a new content part is added to an output item
 */
export const zBaseContentPartAddedEvent = z.object({
    content_index: z.int(),
    item_id: z.string(),
    output_index: z.int(),
    part: z.union([
        zResponseOutputText,
        zOpenAiResponsesRefusalContent
    ]),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.content_part.added']),
        z.string()
    ])
});

/**
 * Event emitted when a content part is complete
 */
export const zBaseContentPartDoneEvent = z.object({
    content_index: z.int(),
    item_id: z.string(),
    output_index: z.int(),
    part: z.union([
        zResponseOutputText,
        zOpenAiResponsesRefusalContent
    ]),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.content_part.done']),
        z.string()
    ])
});

/**
 * Event emitted when a new content part is added to an output item
 */
export const zContentPartAddedEvent = zBaseContentPartAddedEvent.and(z.object({
    part: z.union([
        zResponseOutputText,
        zReasoningTextContent,
        zOpenAiResponsesRefusalContent
    ]).optional()
}));

/**
 * Event emitted when a content part is complete
 */
export const zContentPartDoneEvent = zBaseContentPartDoneEvent.and(z.object({
    part: z.union([
        zResponseOutputText,
        zReasoningTextContent,
        zOpenAiResponsesRefusalContent
    ]).optional()
}));

export const zOutputMessage = z.object({
    content: z.array(z.union([zResponseOutputText, zOpenAiResponsesRefusalContent])),
    id: z.string(),
    phase: z.union([
        z.union([
            z.enum(['commentary']),
            z.string()
        ]),
        z.union([
            z.enum(['final_answer']),
            z.string()
        ])
    ]).nullish(),
    role: z.union([
        z.enum(['assistant']),
        z.string()
    ]),
    status: z.union([
        z.union([
            z.enum(['completed']),
            z.string()
        ]),
        z.union([
            z.enum(['incomplete']),
            z.string()
        ]),
        z.union([
            z.enum(['in_progress']),
            z.string()
        ])
    ]).optional(),
    type: z.union([
        z.enum(['message']),
        z.string()
    ])
});

export const zBaseInputs = z.union([
    z.string(),
    z.array(z.union([
        z.object({
            content: z.union([
                z.array(z.union([
                    zInputText,
                    zInputImage,
                    zInputFile,
                    zInputAudio
                ])),
                z.string()
            ]),
            phase: z.union([
                z.union([
                    z.enum(['commentary']),
                    z.string()
                ]),
                z.union([
                    z.enum(['final_answer']),
                    z.string()
                ])
            ]).nullish(),
            role: z.union([
                z.union([
                    z.enum(['user']),
                    z.string()
                ]),
                z.union([
                    z.enum(['system']),
                    z.string()
                ]),
                z.union([
                    z.enum(['assistant']),
                    z.string()
                ]),
                z.union([
                    z.enum(['developer']),
                    z.string()
                ])
            ]),
            type: z.union([
                z.enum(['message']),
                z.string()
            ]).optional()
        }),
        zOpenAiResponseInputMessageItem,
        zOpenAiResponseFunctionToolCallOutput,
        zOpenAiResponseFunctionToolCall,
        zOutputItemImageGenerationCall,
        zOutputMessage,
        zOpenAiResponseCustomToolCall,
        zOpenAiResponseCustomToolCallOutput,
        zApplyPatchCallItem,
        zApplyPatchCallOutputItem,
        zConfigurationUpdateItem
    ]))
]).nullable();

/**
 * An output message item
 */
export const zOutputMessageItem = zOutputMessage.and(z.record(z.string(), z.unknown()));

/**
 * Error data for UnauthorizedResponse
 */
export const zUnauthorizedResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Unauthorized - Authentication required or invalid credentials
 */
export const zUnauthorizedResponse = z.object({
    error: zUnauthorizedResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

export const zUnknown = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

/**
 * Error data for UnprocessableEntityResponse
 */
export const zUnprocessableEntityResponseErrorData = z.object({
    code: z.int(),
    message: z.string(),
    metadata: z.record(z.string(), z.unknown()).nullish()
});

/**
 * Unprocessable Entity - Semantic validation failure
 */
export const zUnprocessableEntityResponse = z.object({
    error: zUnprocessableEntityResponseErrorData,
    openrouter_metadata: z.record(z.string(), z.unknown()).nullish(),
    user_id: z.string().nullish()
});

/**
 * Token usage information for the response
 */
export const zUsage = zOpenAiResponsesUsage.and(z.object({
    cost: z.number().nullish(),
    cost_details: z.object({
        server_tool_cost: z.number().nullish(),
        upstream_inference_cost: z.number().nullish(),
        upstream_inference_input_cost: z.number(),
        upstream_inference_output_cost: z.number()
    }).optional(),
    deferred_tools_details: zDeferredToolsDetails.optional(),
    is_byok: z.boolean().optional(),
    server_tool_use_details: zServerToolUseDetails.optional()
})).nullable();

export const zVideoGeneration = z.object({
    latency: zPercentileStats,
    request_count: z.int().nullable(),
    throughput: zPercentileStats
});

/**
 * Endpoint performance over the last 30 minutes, keyed by the kind of request served (e.g. `text_generation`, `image_generation`). Additive to the legacy singular latency and throughput fields. Image and video report end-to-end generation time. 3D measures time from job admission to artifact storage, excluding download. Only visible when authenticated with an API key or cookie.
 */
export const zPerfLast30mByWorkload = z.object({
    '3d_generation': zThreeDGeneration.optional(),
    decisions: zDecisions.optional(),
    embeddings: zEmbeddings.optional(),
    extractions: zExtractions.optional(),
    image_generation: zImageGeneration.optional(),
    rerank: zRerank.optional(),
    stt: zStt.optional(),
    text_generation: zTextGeneration.optional(),
    tts: zTts.optional(),
    unknown: zUnknown.optional(),
    video_generation: zVideoGeneration.optional()
});

/**
 * Information about a specific model endpoint
 */
export const zPublicEndpoint = z.object({
    context_length: z.int(),
    latency_last_30m: zPercentileStats,
    max_completion_tokens: z.int().nullable(),
    max_prompt_tokens: z.int().nullable(),
    model_id: z.string(),
    model_name: z.string(),
    name: z.string(),
    native_tools: z.record(z.string(), zNativeTools),
    perf_last_30m_by_workload: zPerfLast30mByWorkload.optional(),
    pricing: zPricing,
    provider_name: zProviderName,
    quantization: zQuantization.nullable(),
    service_tier: zPublicServiceTier,
    status: zEndpointStatus.optional(),
    supported_parameters: z.array(zParameter),
    supports_diarization: z.boolean(),
    supports_image_reference: z.boolean().optional().default(false),
    supports_implicit_caching: z.boolean(),
    supports_multiple_audio_references: z.boolean().optional().default(false),
    supports_tool_choice: zToolChoiceSupport,
    supports_voice_cloning: z.boolean().optional().default(false),
    tag: z.string(),
    throughput_last_30m: zPercentileStats,
    uptime_last_1d: z.number().nullable(),
    uptime_last_30m: z.number().nullable(),
    uptime_last_5m: z.number().nullable()
});

/**
 * List of available endpoints for a model
 */
export const zListEndpointsResponse = z.object({
    architecture: zModelArchitecture.and(z.object({
        input_modalities: z.array(zInputModality),
        instruct_type: zInstructType,
        modality: z.string().nullable(),
        output_modalities: z.array(zOutputModality),
        tokenizer: zModelGroup.nullable()
    })),
    created: z.int(),
    description: z.string(),
    endpoints: z.array(zPublicEndpoint),
    id: z.string(),
    name: z.string()
});

export const zVideoGenerationRequest = z.object({
    aspect_ratio: z.enum([
        '16:9',
        '9:16',
        '1:1',
        '4:3',
        '3:4',
        '3:2',
        '2:3',
        '21:9',
        '9:21',
        '2:1',
        '5:2'
    ]).optional(),
    callback_url: z.url().optional(),
    creativity: z.int().optional(),
    duration: z.int().gte(-1).optional(),
    frame_images: z.array(zFrameImage).optional(),
    generate_audio: z.boolean().optional(),
    input_references: z.array(zInputReference).optional(),
    model: z.string(),
    previous_job_id: z.string().regex(/^gen-vid-\d+-[0-9A-Za-z]{20}$/).optional(),
    prompt: z.string().optional(),
    provider: z.object({
        data_collection: z.enum(['deny', 'allow']).nullish(),
        ignore: z.array(z.union([zProviderName, z.string()])).nullish(),
        only: z.array(z.union([zProviderName, z.string()])).nullish(),
        options: zProviderOptions.optional(),
        order: z.array(z.union([zProviderName, z.string()])).nullish(),
        zdr: z.boolean().nullish()
    }).optional(),
    quality: z.enum(['low', 'high']).optional(),
    resolution: z.enum([
        '360p',
        '480p',
        '720p',
        '768p',
        '1080p',
        '1K',
        '2K',
        '4K'
    ]).optional(),
    seed: z.int().optional(),
    session_id: z.string().max(256).optional(),
    size: z.string().optional(),
    task: z.enum([
        'generate',
        'edit',
        'extend'
    ]).optional(),
    trace: zTraceConfig.optional(),
    upscale_factor: z.number().gt(0).optional(),
    user: z.string().max(256).optional()
});

/**
 * Usage and cost information for the video generation. Available once the job has completed.
 */
export const zVideoGenerationUsage = z.object({
    cost: z.number().nullish(),
    is_byok: z.boolean().optional()
});

export const zVideoGenerationResponse = z.object({
    error: z.string().optional(),
    expires_at: z.int().optional(),
    generation_id: z.string().optional(),
    id: z.string(),
    polling_url: z.string(),
    progress: z.number().gte(0).lte(100).optional(),
    status: z.union([
        z.enum([
            'pending',
            'in_progress',
            'completed',
            'failed',
            'cancelled',
            'expired'
        ]),
        z.string()
    ]),
    status_detail: z.union([
        z.enum([
            'submitting',
            'queued_at_provider',
            'generating',
            'finalizing'
        ]),
        z.string()
    ]).optional(),
    unsigned_urls: z.array(z.string()).optional(),
    urls: z.array(z.string()).optional(),
    usage: zVideoGenerationUsage.optional()
});

export const zVideoModel = z.object({
    allowed_passthrough_parameters: z.array(z.string()),
    canonical_slug: z.string(),
    created: z.int(),
    creativity: z.array(z.int()).nullable(),
    description: z.string().optional(),
    generate_audio: z.boolean().nullable(),
    hugging_face_id: z.string().nullish(),
    id: z.string(),
    input_modalities: z.array(zModelInputModalityV2).min(1).optional(),
    name: z.string(),
    output_modalities: z.array(zModelOutputModalityV2).min(1).optional(),
    pricing_skus: z.record(z.string(), z.string()).nullish(),
    required_input_modalities: z.array(z.union([z.enum([
            'text',
            'image',
            'audio',
            'video'
        ]), z.string()])),
    seed: z.boolean().nullable(),
    supported_aspect_ratios: z.array(z.union([z.enum([
            '16:9',
            '9:16',
            '1:1',
            '4:3',
            '3:4',
            '3:2',
            '2:3',
            '21:9',
            '9:21',
            '2:1',
            '5:2'
        ]), z.string()])).nullable(),
    supported_durations: z.array(z.int()).nullable(),
    supported_frame_images: z.array(z.union([z.enum(['first_frame', 'last_frame']), z.string()])).nullable(),
    supported_qualities: z.array(z.union([z.enum(['low', 'high']), z.string()])).nullable(),
    supported_resolutions: z.array(z.union([z.enum([
            '360p',
            '480p',
            '720p',
            '768p',
            '1080p',
            '1K',
            '2K',
            '4K'
        ]), z.string()])).nullable(),
    supported_sizes: z.array(z.union([z.enum([
            '360x360',
            '360x480',
            '360x540',
            '360x640',
            '360x840',
            '480x360',
            '480x480',
            '480x640',
            '480x720',
            '480x854',
            '480x1120',
            '496x864',
            '540x360',
            '560x752',
            '640x360',
            '640x480',
            '640x640',
            '720x360',
            '720x480',
            '720x720',
            '720x960',
            '720x1080',
            '720x1280',
            '720x1680',
            '752x560',
            '768x768',
            '768x1024',
            '768x1152',
            '768x1366',
            '768x1792',
            '834x1112',
            '840x360',
            '854x480',
            '864x496',
            '960x480',
            '900x360',
            '960x720',
            '960x960',
            '992x432',
            '1024x768',
            '1080x720',
            '1080x1080',
            '1080x1440',
            '1080x1620',
            '1080x1920',
            '1080x2520',
            '1112x834',
            '1120x480',
            '1152x768',
            '1200x480',
            '1280x720',
            '1366x768',
            '1440x720',
            '1440x1080',
            '1440x1440',
            '1440x1920',
            '1440x2160',
            '1440x2560',
            '1440x3360',
            '1470x630',
            '1536x768',
            '1620x1080',
            '1680x720',
            '1792x768',
            '1800x720',
            '1920x768',
            '1920x1080',
            '1920x1440',
            '2160x1080',
            '2160x1440',
            '2160x2160',
            '2160x2880',
            '2160x3240',
            '2160x3840',
            '2160x5040',
            '2520x1080',
            '2560x1440',
            '2880x1440',
            '2700x1080',
            '2880x2160',
            '3240x2160',
            '3360x1440',
            '3600x1440',
            '3840x2160',
            '4320x2160',
            '5040x2160',
            '5400x2160'
        ]), z.string()])).nullable(),
    supported_tasks: z.array(z.union([z.enum([
            'generate',
            'edit',
            'extend'
        ]), z.string()])).nullable(),
    upscale_factor: z.object({
        max: z.number().nullish(),
        min: z.number().nullish()
    }).nullable()
});

export const zVideoModelsListResponse = z.object({
    data: z.array(zVideoModel)
});

/**
 * Which fetch engine to use. "auto" (default) uses native if the provider supports it, otherwise Exa. "native" forces the provider's built-in fetch. "exa" uses Exa Contents API. "openrouter" uses direct HTTP fetch. "firecrawl" uses Firecrawl scrape. "parallel" uses the Parallel extract API.
 */
export const zWebFetchEngineEnum = z.enum([
    'auto',
    'native',
    'openrouter',
    'exa',
    'parallel',
    'firecrawl'
]);

export const zWebFetchPlugin = z.object({
    allowed_domains: z.array(z.string()).optional(),
    blocked_domains: z.array(z.string()).optional(),
    id: z.enum(['web-fetch']),
    max_content_tokens: z.int().optional(),
    max_uses: z.int().optional()
});

/**
 * Configuration for the openrouter:web_fetch server tool
 */
export const zWebFetchServerToolConfig = z.object({
    allowed_domains: z.array(z.string()).optional(),
    blocked_domains: z.array(z.string()).optional(),
    engine: zWebFetchEngineEnum.optional(),
    max_content_tokens: z.int().optional(),
    max_uses: z.int().optional()
});

/**
 * OpenRouter built-in server tool: fetches full content from a URL (web page or PDF)
 */
export const zWebFetchServerTool = z.object({
    parameters: zWebFetchServerToolConfig.optional(),
    type: z.enum(['openrouter:web_fetch'])
});

/**
 * Web search call completed
 */
export const zWebSearchCallCompletedEvent = zOpenAiResponsesSearchCompleted.and(z.record(z.string(), z.unknown()));

/**
 * Web search call in progress
 */
export const zWebSearchCallInProgressEvent = zOpenAiResponsesWebSearchCallInProgress.and(z.record(z.string(), z.unknown()));

/**
 * Web search call is searching
 */
export const zWebSearchCallSearchingEvent = zOpenAiResponsesWebSearchCallSearching.and(z.record(z.string(), z.unknown()));

export const zWebSearchDomainFilter = z.object({
    allowed_domains: z.array(z.string()).nullish(),
    blocked_domains: z.array(z.string()).nullish(),
    excluded_domains: z.array(z.string()).nullish()
}).nullable();

/**
 * The search engine to use for web search.
 */
export const zWebSearchEngine = z.enum([
    'native',
    'exa',
    'firecrawl',
    'parallel',
    'perplexity'
]);

/**
 * Which search engine to use. "auto" (default) uses native if the provider supports it, otherwise Exa. "native" forces the provider's built-in search. "exa" forces the Exa search API. "firecrawl" uses the Firecrawl search API. "parallel" uses the Parallel search API. "perplexity" uses the Perplexity Search API (raw ranked results).
 */
export const zWebSearchEngineEnum = z.union([
    z.enum([
        'native',
        'exa',
        'parallel',
        'firecrawl',
        'perplexity',
        'auto'
    ]),
    z.string()
]);

/**
 * Engine-native search mode. Exa supports instant, fast, auto (default), deep-lite, deep, and deep-reasoning. Parallel supports turbo, fast, basic (default), and advanced. Modes unsupported by the selected engine are ignored.
 */
export const zWebSearchMode = z.union([
    z.enum([
        'instant',
        'fast',
        'auto',
        'deep-lite',
        'deep',
        'deep-reasoning',
        'turbo',
        'basic',
        'advanced'
    ]),
    z.string()
]);

export const zWebSearchSource = z.object({
    type: z.union([
        z.enum(['url']),
        z.string()
    ]),
    url: z.string()
});

export const zWebSearchStatus = z.union([
    z.enum([
        'completed',
        'searching',
        'in_progress',
        'failed',
        'incomplete'
    ]),
    z.string()
]);

export const zOutputItemFileSearchCall = z.object({
    id: z.string(),
    queries: z.array(z.string()),
    status: zWebSearchStatus,
    type: z.union([
        z.enum(['file_search_call']),
        z.string()
    ])
});

export const zOutputFileSearchCallItem = zOutputItemFileSearchCall.and(z.record(z.string(), z.unknown()));

export const zOutputItemWebSearchCall = z.object({
    action: z.union([
        z.object({
            queries: z.array(z.string()).optional(),
            query: z.string(),
            sources: z.array(zWebSearchSource).optional(),
            type: z.union([
                z.enum(['search']),
                z.string()
            ])
        }),
        z.object({
            type: z.union([
                z.enum(['open_page']),
                z.string()
            ]),
            url: z.string().nullish()
        }),
        z.object({
            pattern: z.string(),
            type: z.union([
                z.enum(['find_in_page']),
                z.string()
            ]),
            url: z.string()
        })
    ]).optional(),
    id: z.string(),
    status: zWebSearchStatus,
    type: z.union([
        z.enum(['web_search_call']),
        z.string()
    ])
});

/**
 * The output items of the withheld turn, without reasoning items. The client did not receive these items; their `id` values are assigned by the plugin (`msg_<turn id>`, `fc_<call_id>`, `ctc_<call_id>`, `ig_<turn id>_<index>`, or the provider item id of a native tool call) and differ from the ids the Responses API assigns to delivered items.
 */
export const zAlignmentResponsesRejected = z.array(z.union([
    zOutputMessage,
    zOutputItemReasoning,
    zOutputItemFunctionCall,
    zOutputItemCustomToolCall,
    zOutputItemWebSearchCall,
    zOutputItemFileSearchCall,
    zOutputItemImageGenerationCall,
    zOutputItemApplyPatchCall,
    zOutputItemCodeInterpreterCall,
    zOutputItemCompaction,
    zOutputItemMcpListTools,
    zOutputItemMcpCall,
    zOutputItemMcpApprovalRequest,
    zOutputItemToolSearchCall
]));

export const zAlignmentRejected = z.union([
    zAlignmentChatRejected,
    zAlignmentResponsesRejected
]);

/**
 * OpenRouter-specific details of a failed response, such as the alignment object of an alignment error.
 */
export const zOpenResponsesErrorMetadata = z.object({
    alignment: zAlignment.and(z.object({
        rejected: zAlignmentRejected.optional()
    })).optional()
});

/**
 * Error of a failed response; `metadata` carries OpenRouter-specific details.
 */
export const zOpenResponsesErrorField = z.object({
    code: z.union([
        z.enum([
            'server_error',
            'rate_limit_exceeded',
            'invalid_prompt',
            'vector_store_timeout',
            'invalid_image',
            'invalid_image_format',
            'invalid_base64_image',
            'invalid_image_url',
            'image_too_large',
            'image_too_small',
            'image_parse_error',
            'image_content_policy_violation',
            'invalid_image_mode',
            'image_file_too_large',
            'unsupported_image_media_type',
            'empty_image_file',
            'failed_to_download_image',
            'image_file_not_found',
            'bio_policy',
            'cyber_policy',
            'misalignment_policy_violation',
            'data_residency_mismatch',
            'flex_unavailable',
            'permission_denied'
        ]),
        z.string()
    ]),
    message: z.string(),
    metadata: zOpenResponsesErrorMetadata.optional()
}).nullable();

/**
 * Event emitted when a new output item is added to the response
 */
export const zOutputItemAddedEvent = z.object({
    item: z.discriminatedUnion('type', [
        zOutputMessage.extend({ type: z.literal('message') }),
        zOutputItemReasoning.extend({ type: z.literal('reasoning') }),
        zOutputItemFunctionCall.extend({ type: z.literal('function_call') }),
        zOutputItemCustomToolCall.extend({ type: z.literal('custom_tool_call') }),
        zOutputItemWebSearchCall.extend({ type: z.literal('web_search_call') }),
        zOutputItemFileSearchCall.extend({ type: z.literal('file_search_call') }),
        zOutputItemImageGenerationCall.extend({ type: z.literal('image_generation_call') }),
        zOutputItemApplyPatchCall.extend({ type: z.literal('apply_patch_call') }),
        zOutputItemCodeInterpreterCall.extend({ type: z.literal('code_interpreter_call') }),
        zOutputItemCompaction.extend({ type: z.literal('compaction') }),
        zOutputItemMcpListTools.extend({ type: z.literal('mcp_list_tools') }),
        zOutputItemMcpCall.extend({ type: z.literal('mcp_call') }),
        zOutputItemMcpApprovalRequest.extend({ type: z.literal('mcp_approval_request') }),
        zOutputItemToolSearchCall.extend({ type: z.literal('tool_search_call') })
    ]),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.output_item.added']),
        z.string()
    ])
});

/**
 * Event emitted when an output item is complete
 */
export const zOutputItemDoneEvent = z.object({
    item: z.discriminatedUnion('type', [
        zOutputMessage.extend({ type: z.literal('message') }),
        zOutputItemReasoning.extend({ type: z.literal('reasoning') }),
        zOutputItemFunctionCall.extend({ type: z.literal('function_call') }),
        zOutputItemCustomToolCall.extend({ type: z.literal('custom_tool_call') }),
        zOutputItemWebSearchCall.extend({ type: z.literal('web_search_call') }),
        zOutputItemFileSearchCall.extend({ type: z.literal('file_search_call') }),
        zOutputItemImageGenerationCall.extend({ type: z.literal('image_generation_call') }),
        zOutputItemApplyPatchCall.extend({ type: z.literal('apply_patch_call') }),
        zOutputItemCodeInterpreterCall.extend({ type: z.literal('code_interpreter_call') }),
        zOutputItemCompaction.extend({ type: z.literal('compaction') }),
        zOutputItemMcpListTools.extend({ type: z.literal('mcp_list_tools') }),
        zOutputItemMcpCall.extend({ type: z.literal('mcp_call') }),
        zOutputItemMcpApprovalRequest.extend({ type: z.literal('mcp_approval_request') }),
        zOutputItemToolSearchCall.extend({ type: z.literal('tool_search_call') })
    ]),
    output_index: z.int(),
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.output_item.done']),
        z.string()
    ])
});

export const zOutputWebSearchCallItem = zOutputItemWebSearchCall.and(z.record(z.string(), z.unknown()));

/**
 * An output item from the response
 */
export const zOutputItems = z.union([
    z.object({
        type: z.literal('message')
    }).and(zOutputMessageItem),
    z.object({
        type: z.literal('reasoning')
    }).and(zOutputReasoningItem),
    z.object({
        type: z.literal('function_call')
    }).and(zOutputFunctionCallItem),
    z.object({
        type: z.literal('web_search_call')
    }).and(zOutputWebSearchCallItem),
    z.object({
        type: z.literal('file_search_call')
    }).and(zOutputFileSearchCallItem),
    z.object({
        type: z.literal('image_generation_call')
    }).and(zOutputImageGenerationCallItem),
    z.object({
        type: z.literal('code_interpreter_call')
    }).and(zOutputCodeInterpreterCallItem),
    z.object({
        type: z.literal('computer_call')
    }).and(zOutputComputerCallItem),
    z.object({
        type: z.literal('openrouter:datetime')
    }).and(zOutputDatetimeItem),
    z.object({
        type: z.literal('openrouter:web_search')
    }).and(zOutputWebSearchServerToolItem),
    z.object({
        type: z.literal('openrouter:code_interpreter')
    }).and(zOutputCodeInterpreterServerToolItem),
    z.object({
        type: z.literal('openrouter:file_search')
    }).and(zOutputFileSearchServerToolItem),
    z.object({
        type: z.literal('openrouter:image_generation')
    }).and(zOutputImageGenerationServerToolItem),
    z.object({
        type: z.literal('openrouter:browser_use')
    }).and(zOutputBrowserUseServerToolItem),
    z.object({
        type: z.literal('openrouter:bash')
    }).and(zOutputBashServerToolItem),
    z.object({
        type: z.literal('openrouter:text_editor')
    }).and(zOutputTextEditorServerToolItem),
    z.object({
        type: z.literal('openrouter:apply_patch')
    }).and(zOutputApplyPatchServerToolItem),
    z.object({
        type: z.literal('apply_patch_call')
    }).and(zOutputApplyPatchCallItem),
    z.object({
        type: z.literal('compaction')
    }).and(zOutputCompactionItem),
    z.object({
        type: z.literal('shell_call')
    }).and(zOutputShellCallItem),
    z.object({
        type: z.literal('shell_call_output')
    }).and(zOutputShellCallOutputItem),
    z.object({
        type: z.literal('openrouter:shell')
    }).and(zOutputShellServerToolItem),
    z.object({
        type: z.literal('openrouter:web_fetch')
    }).and(zOutputWebFetchServerToolItem),
    z.object({
        type: z.literal('openrouter:tool_search')
    }).and(zOutputToolSearchServerToolItem),
    z.object({
        type: z.literal('openrouter:memory')
    }).and(zOutputMemoryServerToolItem),
    z.object({
        type: z.literal('mcp_list_tools')
    }).and(zMcpListToolsItem),
    z.object({
        type: z.literal('mcp_call')
    }).and(zMcpCallItem),
    z.object({
        type: z.literal('mcp_approval_request')
    }).and(zMcpApprovalRequestItem),
    z.object({
        type: z.literal('openrouter:experimental__search_models')
    }).and(zOutputSearchModelsServerToolItem),
    z.object({
        type: z.literal('openrouter:fusion')
    }).and(zOutputFusionServerToolItem),
    z.object({
        type: z.literal('openrouter:advisor')
    }).and(zOutputAdvisorServerToolItem),
    z.object({
        type: z.literal('openrouter:subagent')
    }).and(zOutputSubagentServerToolItem),
    z.object({
        type: z.literal('openrouter:files')
    }).and(zOutputFilesServerToolItem),
    z.object({
        type: z.literal('custom_tool_call')
    }).and(zOutputCustomToolCallItem),
    z.object({
        type: z.literal('tool_search_call')
    }).and(zOutputToolSearchCallItem),
    z.object({
        type: z.literal('openrouter:armor_blocked')
    }).and(zOutputArmorBlockedItem)
]);

/**
 * Event emitted when a new output item is added to the response
 */
export const zStreamEventsResponseOutputItemAdded = zOutputItemAddedEvent.and(z.object({
    item: zOutputItems.optional()
}));

/**
 * Event emitted when an output item is complete
 */
export const zStreamEventsResponseOutputItemDone = zOutputItemDoneEvent.and(z.object({
    item: zOutputItems.optional()
}));

/**
 * User location information for web search
 */
export const zWebSearchUserLocation = z.object({
    city: z.string().nullish(),
    country: z.string().nullish(),
    region: z.string().nullish(),
    timezone: z.string().nullish(),
    type: z.union([
        z.enum(['approximate']),
        z.string()
    ]).optional()
}).nullable();

/**
 * Approximate user location for location-biased results.
 */
export const zWebSearchUserLocationServerTool = z.object({
    city: z.string().nullish(),
    country: z.string().nullish(),
    region: z.string().nullish(),
    timezone: z.string().nullish(),
    type: z.enum(['approximate']).optional()
});

/**
 * Enable SpaceXSI X (Twitter) search alongside native web search, with optional filters. Only applies to SpaceXSI endpoints with native search; omit to search the web only. X search is billed separately by SpaceXSI, per post and per user profile fetched.
 */
export const zXSearchOptions = z.object({
    allowed_x_handles: z.array(z.string()).max(20).optional(),
    enable_image_understanding: z.boolean().optional(),
    enable_video_understanding: z.boolean().optional(),
    excluded_x_handles: z.array(z.string()).max(20).optional(),
    from_date: z.iso.date().optional(),
    to_date: z.iso.date().optional()
});

/**
 * Web search tool configuration
 */
export const zLegacyWebSearchServerTool = z.object({
    engine: zWebSearchEngineEnum.optional(),
    filters: zWebSearchDomainFilter.optional(),
    max_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_context_size: zSearchContextSizeEnum.optional(),
    type: z.union([
        z.enum(['web_search']),
        z.string()
    ]),
    user_location: zWebSearchUserLocation.optional(),
    x_search: zXSearchOptions.optional()
});

/**
 * Web search preview tool configuration (2025-03-11 version)
 */
export const zPreview20250311WebSearchServerTool = z.object({
    engine: zWebSearchEngineEnum.optional(),
    filters: zWebSearchDomainFilter.optional(),
    max_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_context_size: zSearchContextSizeEnum.optional(),
    type: z.union([
        z.enum(['web_search_preview_2025_03_11']),
        z.string()
    ]),
    user_location: zPreviewWebSearchUserLocation.optional(),
    x_search: zXSearchOptions.optional()
});

/**
 * Web search preview tool configuration
 */
export const zPreviewWebSearchServerTool = z.object({
    engine: zWebSearchEngineEnum.optional(),
    filters: zWebSearchDomainFilter.optional(),
    max_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_context_size: zSearchContextSizeEnum.optional(),
    type: z.union([
        z.enum(['web_search_preview']),
        z.string()
    ]),
    user_location: zPreviewWebSearchUserLocation.optional(),
    x_search: zXSearchOptions.optional()
});

export const zWebSearchConfig = z.object({
    allowed_domains: z.array(z.string()).optional(),
    engine: zWebSearchEngineEnum.optional(),
    excluded_domains: z.array(z.string()).optional(),
    max_characters: z.int().optional(),
    max_results: z.int().optional(),
    max_total_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_context_size: zSearchQualityLevel.optional(),
    user_location: zWebSearchUserLocationServerTool.optional(),
    x_search: zXSearchOptions.optional()
});

/**
 * Web search tool using OpenAI Responses API syntax. Automatically converted to openrouter:web_search.
 */
export const zChatWebSearchShorthand = z.object({
    allowed_domains: z.array(z.string()).optional(),
    engine: zWebSearchEngineEnum.optional(),
    excluded_domains: z.array(z.string()).optional(),
    max_characters: z.int().optional(),
    max_results: z.int().optional(),
    max_total_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    parameters: zWebSearchConfig.optional(),
    search_context_size: zSearchQualityLevel.optional(),
    type: z.enum([
        'web_search',
        'web_search_preview',
        'web_search_preview_2025_03_11',
        'web_search_2025_08_26'
    ]),
    user_location: zWebSearchUserLocationServerTool.optional(),
    x_search: zXSearchOptions.optional()
});

/**
 * OpenRouter built-in server tool: searches the web for current information
 */
export const zOpenRouterWebSearchServerTool = z.object({
    parameters: zWebSearchConfig.optional(),
    type: z.enum(['openrouter:web_search'])
});

/**
 * Tool definition for function calling (regular function or OpenRouter built-in server tool)
 */
export const zChatFunctionTool = z.union([
    z.object({
        cache_control: zChatContentCacheControl.optional(),
        defer_loading: z.boolean().optional(),
        function: z.object({
            defer_loading: z.boolean().optional(),
            description: z.string().optional(),
            name: z.string().max(64),
            parameters: z.record(z.string(), z.unknown()).optional(),
            strict: z.boolean().nullish()
        }),
        type: z.enum(['function'])
    }),
    zAdvisorServerToolOpenRouter,
    zBashServerTool,
    zDatetimeServerTool,
    zFilesServerTool,
    zFusionServerToolOpenRouter,
    zImageGenerationServerToolOpenRouter,
    zChatSearchModelsServerTool,
    zSubagentServerToolOpenRouter,
    zWebFetchServerTool,
    zOpenRouterWebSearchServerTool,
    zChatWebSearchShorthand,
    zChatDynamicServerTool
]);

export const zWebSearchPlugin = z.object({
    enabled: z.boolean().optional(),
    engine: zWebSearchEngine.optional(),
    exclude_domains: z.array(z.string()).optional(),
    id: z.enum(['web']),
    include_domains: z.array(z.string()).optional(),
    max_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_prompt: z.string().optional(),
    user_location: zWebSearchUserLocation.optional(),
    x_search: zXSearchOptions.optional()
});

/**
 * Chat completion request parameters
 */
export const zChatRequest = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    debug: zChatDebugOptions.optional(),
    deferred_tools: zDeferredToolsControl.optional(),
    frequency_penalty: z.number().nullish(),
    image_config: zImageConfig.optional(),
    logit_bias: z.record(z.string(), z.number()).nullish(),
    logprobs: z.boolean().nullish(),
    max_completion_tokens: z.int().nullish(),
    max_tokens: z.int().nullish(),
    messages: z.array(zChatMessages).min(1),
    metadata: z.record(z.string(), z.string()).optional(),
    min_p: z.number().nullish(),
    modalities: z.array(z.enum([
        'text',
        'image',
        'audio'
    ])).optional(),
    model: zModelName.optional(),
    models: zChatModelNames.optional(),
    parallel_tool_calls: z.boolean().nullish(),
    plugins: z.array(z.union([
        zAutoRouterPlugin,
        zAutoBetaRouterPlugin,
        zModerationPlugin,
        zWebSearchPlugin,
        zWebFetchPlugin,
        zFileParserPlugin,
        zResponseHealingPlugin,
        zContextCompressionPlugin,
        zParetoRouterPlugin,
        zFusionPlugin,
        zSwitchyardRouterPlugin,
        zJevRouterPlugin,
        zAlignmentPlugin,
        zArmorPlugin
    ])).optional(),
    prediction: zPrediction.optional(),
    presence_penalty: z.number().nullish(),
    prompt_cache_key: z.string().nullish(),
    prompt_cache_options: zPromptCacheOptions.optional(),
    provider: zProviderPreferences.optional(),
    reasoning: z.object({
        context: zReasoningContext.optional(),
        effort: z.enum([
            'max',
            'xhigh',
            'high',
            'medium',
            'low',
            'minimal',
            'none'
        ]).nullish(),
        enabled: z.boolean().optional(),
        exclude: z.boolean().optional(),
        max_tokens: z.int().nullish(),
        mode: zReasoningMode.optional(),
        summary: zChatReasoningSummaryVerbosityEnum.optional()
    }).optional(),
    reasoning_effort: z.enum([
        'max',
        'xhigh',
        'high',
        'medium',
        'low',
        'minimal',
        'none'
    ]).nullish(),
    repetition_penalty: z.number().nullish(),
    response_format: z.discriminatedUnion('type', [
        zChatFormatTextConfig.extend({ type: z.literal('text') }),
        zChatFormatJsonObjectConfig.extend({ type: z.literal('json_object') }),
        zChatFormatJsonSchemaConfig.extend({ type: z.literal('json_schema') }),
        zChatFormatGrammarConfig.extend({ type: z.literal('grammar') }),
        zChatFormatPythonConfig.extend({ type: z.literal('python') })
    ]).optional(),
    route: zDeprecatedRoute.optional(),
    seed: z.int().nullish(),
    service_tier: z.enum([
        'auto',
        'default',
        'fast',
        'flex',
        'priority',
        'scale',
        'ultrafast'
    ]).nullish(),
    session_id: z.string().max(256).optional(),
    stop: z.union([
        z.string(),
        z.array(z.string()).max(4)
    ]).nullish(),
    stop_server_tools_when: zStopServerToolsWhen.optional(),
    stream: z.boolean().optional().default(false),
    stream_options: zChatStreamOptions.optional(),
    temperature: z.number().nullish(),
    tool_choice: zChatToolChoice.optional(),
    tools: z.array(zChatFunctionTool).optional(),
    top_a: z.number().nullish(),
    top_k: z.int().nullish(),
    top_logprobs: z.int().nullish(),
    top_p: z.number().nullish(),
    trace: zTraceConfig.optional(),
    user: z.string().optional()
});

/**
 * Request schema for Anthropic Messages API endpoint
 */
export const zMessagesRequest = z.object({
    cache_control: zAnthropicCacheControlDirective.optional(),
    context_management: z.object({
        edits: z.array(z.union([
            z.object({
                clear_at_least: zAnthropicInputTokensClearAtLeast.optional(),
                clear_tool_inputs: z.union([
                    z.boolean(),
                    z.array(z.string())
                ]).nullish(),
                exclude_tools: z.array(z.string()).nullish(),
                keep: zAnthropicToolUsesKeep.optional(),
                trigger: z.discriminatedUnion('type', [
                    zAnthropicInputTokensTrigger.extend({ type: z.literal('input_tokens') }),
                    zAnthropicToolUsesTrigger.extend({ type: z.literal('tool_uses') })
                ]).optional(),
                type: z.enum(['clear_tool_uses_20250919'])
            }),
            z.object({
                keep: z.union([
                    zAnthropicThinkingTurns,
                    z.object({
                        type: z.enum(['all'])
                    }),
                    z.enum(['all'])
                ]).optional(),
                type: z.enum(['clear_thinking_20251015'])
            }),
            z.object({
                instructions: z.string().nullish(),
                pause_after_compaction: z.boolean().optional(),
                trigger: zAnthropicInputTokensTrigger.and(z.record(z.string(), z.unknown())).nullish(),
                type: z.enum(['compact_20260112'])
            })
        ])).optional()
    }).nullish(),
    deferred_tools: zDeferredToolsControl.optional(),
    fallbacks: z.array(zMessagesFallbackParam).nullish(),
    max_tokens: z.int().optional(),
    mcp_servers: z.array(zMessagesMcpServer).optional(),
    messages: z.array(zMessagesMessageParam).nullable(),
    metadata: z.object({
        user_id: z.string().nullish()
    }).optional(),
    model: z.string(),
    models: z.array(z.string()).optional(),
    output_config: zMessagesOutputConfig.optional(),
    plugins: z.array(z.union([
        zAutoRouterPlugin,
        zAutoBetaRouterPlugin,
        zModerationPlugin,
        zWebSearchPlugin,
        zWebFetchPlugin,
        zFileParserPlugin,
        zResponseHealingPlugin,
        zContextCompressionPlugin,
        zParetoRouterPlugin,
        zFusionPlugin,
        zSwitchyardRouterPlugin,
        zJevRouterPlugin,
        zAlignmentPlugin,
        zArmorPlugin
    ])).optional(),
    provider: zProviderPreferences.optional(),
    route: zDeprecatedRoute.optional(),
    safeguards: z.array(zAnthropicSafeguard).nullish(),
    service_tier: z.string().optional(),
    session_id: z.string().max(256).optional(),
    speed: zAnthropicSpeed.optional(),
    stop_sequences: z.array(z.string()).optional(),
    stop_server_tools_when: zStopServerToolsWhen.optional(),
    stream: z.boolean().optional(),
    system: z.union([
        z.string(),
        z.array(zAnthropicTextBlockParam)
    ]).optional(),
    temperature: z.number().optional(),
    thinking: z.union([
        z.object({
            block_binding: zAnthropicThinkingBlockBinding.optional(),
            budget_tokens: z.int(),
            display: zAnthropicThinkingDisplay.optional(),
            type: z.enum(['enabled'])
        }),
        z.object({
            type: z.enum(['disabled'])
        }),
        z.object({
            block_binding: zAnthropicThinkingBlockBinding.optional(),
            display: zAnthropicThinkingDisplay.optional(),
            type: z.enum(['adaptive'])
        }),
        z.strictObject({
            type: z.enum(['between_tools'])
        })
    ]).optional(),
    tool_choice: z.union([
        z.object({
            disable_parallel_tool_use: z.boolean().optional(),
            type: z.enum(['auto'])
        }),
        z.object({
            disable_parallel_tool_use: z.boolean().optional(),
            type: z.enum(['any'])
        }),
        z.object({
            type: z.enum(['none'])
        }),
        z.object({
            disable_parallel_tool_use: z.boolean().optional(),
            name: z.string(),
            type: z.enum(['tool'])
        })
    ]).optional(),
    tools: z.array(z.union([
        z.object({
            cache_control: zAnthropicCacheControlDirective.optional(),
            defer_loading: z.boolean().optional(),
            description: z.string().optional(),
            input_schema: z.object({
                properties: z.unknown().optional(),
                required: z.array(z.string()).nullish(),
                type: z.string().optional().default('object')
            }),
            name: z.string(),
            strict: z.boolean().optional(),
            type: z.enum(['custom']).optional()
        }),
        z.object({
            cache_control: zAnthropicCacheControlDirective.optional(),
            name: z.enum(['bash']),
            type: z.enum(['bash_20250124'])
        }),
        z.object({
            cache_control: zAnthropicCacheControlDirective.optional(),
            name: z.enum(['str_replace_editor']),
            type: z.enum(['text_editor_20250124'])
        }),
        z.object({
            allowed_domains: z.array(z.string()).nullish(),
            blocked_domains: z.array(z.string()).nullish(),
            cache_control: zAnthropicCacheControlDirective.optional(),
            max_uses: z.int().nullish(),
            name: z.enum(['web_search']),
            type: z.enum(['web_search_20250305']),
            user_location: zAnthropicWebSearchToolUserLocation.optional()
        }),
        z.object({
            allowed_callers: zAnthropicAllowedCallers.optional(),
            allowed_domains: z.array(z.string()).nullish(),
            blocked_domains: z.array(z.string()).nullish(),
            cache_control: zAnthropicCacheControlDirective.optional(),
            max_uses: z.int().nullish(),
            name: z.enum(['web_search']),
            type: z.enum(['web_search_20260209']),
            user_location: zAnthropicWebSearchToolUserLocation.optional()
        }),
        z.object({
            allowed_callers: zAnthropicAllowedCallers.optional(),
            cache_control: zAnthropicCacheControlDirective.optional(),
            caching: zAnthropicCacheControlDirective.nullish(),
            defer_loading: z.boolean().optional(),
            max_uses: z.int().optional(),
            model: z.string(),
            name: z.enum(['advisor']),
            type: z.enum(['advisor_20260301'])
        }),
        zBashServerTool,
        zDatetimeServerTool,
        zImageGenerationServerToolOpenRouter,
        zMessagesSearchModelsServerTool,
        zWebFetchServerTool,
        zOpenRouterWebSearchServerTool,
        z.object({
            type: z.string()
        }),
        zAnthropicToolSearchToolBm25,
        zAnthropicToolSearchToolRegex,
        zShellServerToolOpenRouter,
        zToolSearchServerTool
    ])).optional(),
    top_k: z.int().optional(),
    top_p: z.number().optional(),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional()
});

/**
 * Web search tool configuration (2025-08-26 version)
 */
export const zWebSearchServerTool = z.object({
    engine: zWebSearchEngineEnum.optional(),
    filters: zWebSearchDomainFilter.optional(),
    max_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_context_size: zSearchContextSizeEnum.optional(),
    type: z.union([
        z.enum(['web_search_2025_08_26']),
        z.string()
    ]),
    user_location: zWebSearchUserLocation.optional(),
    x_search: zXSearchOptions.optional()
});

export const zBaseResponsesResult = z.object({
    background: z.boolean().nullish(),
    completed_at: z.int().nullable(),
    created_at: z.int(),
    error: zResponsesErrorField,
    frequency_penalty: z.number().nullable(),
    id: z.string(),
    incomplete_details: zIncompleteDetails,
    instructions: zBaseInputs,
    max_output_tokens: z.int().nullish(),
    max_tool_calls: z.int().nullish(),
    metadata: zRequestMetadata,
    model: z.string(),
    object: z.union([
        z.enum(['response']),
        z.string()
    ]),
    output: z.array(z.union([
        zOutputMessage,
        zOutputItemReasoning,
        zOutputItemFunctionCall,
        zOutputItemCustomToolCall,
        zOutputItemWebSearchCall,
        zOutputItemFileSearchCall,
        zOutputItemImageGenerationCall,
        zOutputItemApplyPatchCall,
        zOutputItemCodeInterpreterCall,
        zOutputItemCompaction,
        zOutputItemMcpListTools,
        zOutputItemMcpCall,
        zOutputItemMcpApprovalRequest,
        zOutputItemToolSearchCall
    ])),
    output_text: z.string().optional(),
    parallel_tool_calls: z.boolean(),
    presence_penalty: z.number().nullable(),
    previous_response_id: z.string().nullish(),
    prompt: zStoredPromptTemplate.optional(),
    prompt_cache_key: z.string().nullish(),
    prompt_cache_options: zPromptCacheOptions.optional(),
    reasoning: zBaseReasoningConfig.optional(),
    safety_identifier: z.string().nullish(),
    service_tier: zServiceTier.optional(),
    status: zOpenAiResponsesResponseStatus,
    store: z.boolean().optional(),
    temperature: z.number().nullable(),
    text: zTextConfig.optional(),
    tool_choice: zOpenAiResponsesToolChoice,
    tools: z.array(z.union([
        zFunctionTool.and(z.object({
            allowed_callers: z.array(z.union([z.enum(['direct', 'programmatic']), z.string()])).nullish(),
            async: z.boolean().optional(),
            defer_loading: z.boolean().optional(),
            output_schema: z.record(z.string(), z.unknown()).nullish()
        })),
        zPreviewWebSearchServerTool,
        zPreview20250311WebSearchServerTool,
        zLegacyWebSearchServerTool,
        zWebSearchServerTool,
        zFileSearchServerTool,
        zComputerUseServerTool,
        zCodeInterpreterServerTool,
        zMcpServerTool,
        zImageGenerationServerTool,
        zCodexLocalShellTool,
        zShellServerTool,
        zApplyPatchServerTool,
        zCustomTool,
        zNamespaceTool
    ])),
    top_logprobs: z.int().optional(),
    top_p: z.number().nullable(),
    truncation: zTruncation.optional(),
    usage: zOpenAiResponsesUsage.optional(),
    user: z.string().nullish()
});

/**
 * Event emitted when a response has completed successfully
 */
export const zCompletedEvent = z.object({
    response: zBaseResponsesResult,
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.completed']),
        z.string()
    ])
});

/**
 * Event emitted when a response is created
 */
export const zCreatedEvent = z.object({
    response: zBaseResponsesResult,
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.created']),
        z.string()
    ])
});

/**
 * Event emitted when a response has failed
 */
export const zFailedEvent = z.object({
    response: zBaseResponsesResult,
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.failed']),
        z.string()
    ])
});

/**
 * Event emitted when a response is in progress
 */
export const zInProgressEvent = z.object({
    response: zBaseResponsesResult,
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.in_progress']),
        z.string()
    ])
});

/**
 * Event emitted when a response is incomplete
 */
export const zIncompleteEvent = z.object({
    response: zBaseResponsesResult,
    sequence_number: z.int(),
    type: z.union([
        z.enum(['response.incomplete']),
        z.string()
    ])
});

/**
 * Complete non-streaming response from the Responses API
 */
export const zOpenResponsesResult = zBaseResponsesResult.and(z.object({
    access_programs: z.object({
        cyber: z.union([
            z.enum([
                'standard',
                'daybreak_blue',
                'daybreak_red'
            ]),
            z.string()
        ])
    }).nullish().default(null),
    alignment: zAlignment.optional(),
    error: zOpenResponsesErrorField.optional(),
    error_type: zApiErrorType.optional(),
    input_transformations: z.array(zResponsesInputTransformation).optional(),
    openrouter_metadata: zOpenRouterMetadata.optional(),
    output: z.array(zOutputItems).optional(),
    safeguard_results: z.array(zArmorSafeguardResult).optional(),
    service_tier: z.string().nullish(),
    text: zTextExtendedConfig.optional(),
    usage: zUsage.optional()
}));

/**
 * Event emitted when a response is created
 */
export const zOpenResponsesCreatedEvent = zCreatedEvent.and(z.object({
    response: zOpenResponsesResult.optional()
}));

/**
 * Event emitted when a response is in progress
 */
export const zOpenResponsesInProgressEvent = zInProgressEvent.and(z.object({
    response: zOpenResponsesResult.optional()
}));

/**
 * Event emitted when a response has completed successfully
 */
export const zStreamEventsResponseCompleted = zCompletedEvent.and(z.object({
    response: zOpenResponsesResult.optional()
}));

/**
 * Event emitted when a response has failed
 */
export const zStreamEventsResponseFailed = zFailedEvent.and(z.object({
    response: zOpenResponsesResult.optional()
}));

/**
 * Event emitted when a response is incomplete
 */
export const zStreamEventsResponseIncomplete = zIncompleteEvent.and(z.object({
    response: zOpenResponsesResult.optional()
}));

/**
 * Union of all possible event types emitted during response streaming
 */
export const zStreamEvents = z.union([
    z.object({
        type: z.literal('response.created')
    }).and(zOpenResponsesCreatedEvent),
    z.object({
        type: z.literal('response.in_progress')
    }).and(zOpenResponsesInProgressEvent),
    z.object({
        type: z.literal('response.completed')
    }).and(zStreamEventsResponseCompleted),
    z.object({
        type: z.literal('response.incomplete')
    }).and(zStreamEventsResponseIncomplete),
    z.object({
        type: z.literal('response.failed')
    }).and(zStreamEventsResponseFailed),
    z.object({
        type: z.literal('error')
    }).and(zErrorEvent),
    z.object({
        type: z.literal('response.output_item.added')
    }).and(zStreamEventsResponseOutputItemAdded),
    z.object({
        type: z.literal('response.output_item.done')
    }).and(zStreamEventsResponseOutputItemDone),
    z.object({
        type: z.literal('response.content_part.added')
    }).and(zContentPartAddedEvent),
    z.object({
        type: z.literal('response.content_part.done')
    }).and(zContentPartDoneEvent),
    z.object({
        type: z.literal('response.output_text.delta')
    }).and(zTextDeltaEvent),
    z.object({
        type: z.literal('response.output_text.done')
    }).and(zTextDoneEvent),
    z.object({
        type: z.literal('response.refusal.delta')
    }).and(zRefusalDeltaEvent),
    z.object({
        type: z.literal('response.refusal.done')
    }).and(zRefusalDoneEvent),
    z.object({
        type: z.literal('response.output_text.annotation.added')
    }).and(zAnnotationAddedEvent),
    z.object({
        type: z.literal('response.function_call_arguments.delta')
    }).and(zFunctionCallArgsDeltaEvent),
    z.object({
        type: z.literal('response.function_call_arguments.done')
    }).and(zFunctionCallArgsDoneEvent),
    z.object({
        type: z.literal('response.reasoning_text.delta')
    }).and(zReasoningDeltaEvent),
    z.object({
        type: z.literal('response.reasoning_text.done')
    }).and(zReasoningDoneEvent),
    z.object({
        type: z.literal('response.reasoning_summary_part.added')
    }).and(zReasoningSummaryPartAddedEvent),
    z.object({
        type: z.literal('response.reasoning_summary_part.done')
    }).and(zReasoningSummaryPartDoneEvent),
    z.object({
        type: z.literal('response.reasoning_summary_text.delta')
    }).and(zReasoningSummaryTextDeltaEvent),
    z.object({
        type: z.literal('response.reasoning_summary_text.done')
    }).and(zReasoningSummaryTextDoneEvent),
    z.object({
        type: z.literal('response.image_generation_call.in_progress')
    }).and(zImageGenCallInProgressEvent),
    z.object({
        type: z.literal('response.image_generation_call.generating')
    }).and(zImageGenCallGeneratingEvent),
    z.object({
        type: z.literal('response.image_generation_call.partial_image')
    }).and(zImageGenCallPartialImageEvent),
    z.object({
        type: z.literal('response.image_generation_call.completed')
    }).and(zImageGenCallCompletedEvent),
    z.object({
        type: z.literal('response.code_interpreter_call.in_progress')
    }).and(zCodeInterpreterCallInProgressEvent),
    z.object({
        type: z.literal('response.code_interpreter_call.interpreting')
    }).and(zCodeInterpreterCallInterpretingEvent),
    z.object({
        type: z.literal('response.code_interpreter_call.completed')
    }).and(zCodeInterpreterCallCompletedEvent),
    z.object({
        type: z.literal('response.code_interpreter_call_code.delta')
    }).and(zCodeInterpreterCallCodeDeltaEvent),
    z.object({
        type: z.literal('response.code_interpreter_call_code.done')
    }).and(zCodeInterpreterCallCodeDoneEvent),
    z.object({
        type: z.literal('response.web_search_call.in_progress')
    }).and(zWebSearchCallInProgressEvent),
    z.object({
        type: z.literal('response.web_search_call.searching')
    }).and(zWebSearchCallSearchingEvent),
    z.object({
        type: z.literal('response.web_search_call.completed')
    }).and(zWebSearchCallCompletedEvent),
    z.object({
        type: z.literal('response.custom_tool_call_input.delta')
    }).and(zCustomToolCallInputDeltaEvent),
    z.object({
        type: z.literal('response.custom_tool_call_input.done')
    }).and(zCustomToolCallInputDoneEvent),
    z.object({
        type: z.literal('response.apply_patch_call_operation_diff.delta')
    }).and(zApplyPatchCallOperationDiffDeltaEvent),
    z.object({
        type: z.literal('response.apply_patch_call_operation_diff.done')
    }).and(zApplyPatchCallOperationDiffDoneEvent),
    z.object({
        type: z.literal('response.fusion_call.in_progress')
    }).and(zFusionCallInProgressEvent),
    z.object({
        type: z.literal('response.fusion_call.panel.added')
    }).and(zFusionCallPanelAddedEvent),
    z.object({
        type: z.literal('response.fusion_call.panel.delta')
    }).and(zFusionCallPanelDeltaEvent),
    z.object({
        type: z.literal('response.fusion_call.panel.reasoning.delta')
    }).and(zFusionCallPanelReasoningDeltaEvent),
    z.object({
        type: z.literal('response.fusion_call.panel.completed')
    }).and(zFusionCallPanelCompletedEvent),
    z.object({
        type: z.literal('response.fusion_call.panel.failed')
    }).and(zFusionCallPanelFailedEvent),
    z.object({
        type: z.literal('response.fusion_call.analysis.in_progress')
    }).and(zFusionCallAnalysisInProgressEvent),
    z.object({
        type: z.literal('response.fusion_call.analysis.completed')
    }).and(zFusionCallAnalysisCompletedEvent),
    z.object({
        type: z.literal('response.fusion_call.completed')
    }).and(zFusionCallCompletedEvent),
    z.object({
        type: z.literal('response.mcp_list_tools.in_progress')
    }).and(zMcpListToolsInProgressEvent),
    z.object({
        type: z.literal('response.mcp_list_tools.completed')
    }).and(zMcpListToolsCompletedEvent),
    z.object({
        type: z.literal('response.mcp_list_tools.failed')
    }).and(zMcpListToolsFailedEvent),
    z.object({
        type: z.literal('response.mcp_call.in_progress')
    }).and(zMcpCallInProgressEvent),
    z.object({
        type: z.literal('response.mcp_call_arguments.delta')
    }).and(zMcpCallArgumentsDeltaEvent),
    z.object({
        type: z.literal('response.mcp_call_arguments.done')
    }).and(zMcpCallArgumentsDoneEvent),
    z.object({
        type: z.literal('response.mcp_call.completed')
    }).and(zMcpCallCompletedEvent),
    z.object({
        type: z.literal('response.mcp_call.failed')
    }).and(zMcpCallFailedEvent),
    z.object({
        type: z.literal('response.debug')
    }).and(zDebugEvent)
]);

export const zResponsesStreamingResponse = z.object({
    data: zStreamEvents
});

/**
 * Configuration for the openrouter:web_search server tool
 */
export const zWebSearchServerToolConfig = z.object({
    allowed_domains: z.array(z.string()).optional(),
    engine: zWebSearchEngineEnum.optional(),
    excluded_domains: z.array(z.string()).optional(),
    max_characters: z.int().optional(),
    max_results: z.int().optional(),
    max_total_results: z.int().optional(),
    max_uses: z.int().optional(),
    mode: zWebSearchMode.optional(),
    search_context_size: zSearchQualityLevel.optional(),
    user_location: zWebSearchUserLocationServerTool.optional(),
    x_search: zXSearchOptions.optional()
});

/**
 * OpenRouter built-in server tool: searches the web for current information
 */
export const zWebSearchServerToolOpenRouter = z.object({
    parameters: zWebSearchServerToolConfig.optional(),
    type: z.enum(['openrouter:web_search'])
});

/**
 * Additional tools made available to the model at this point in the input
 */
export const zAdditionalToolsItem = z.object({
    id: z.string().nullish(),
    role: z.enum([
        'unknown',
        'user',
        'assistant',
        'system',
        'critic',
        'discriminator',
        'developer',
        'tool'
    ]),
    tools: z.array(z.union([
        zFunctionTool.and(z.object({
            allowed_callers: z.array(z.enum(['direct', 'programmatic'])).nullish(),
            async: z.boolean().optional(),
            defer_loading: z.boolean().optional(),
            output_schema: z.record(z.string(), z.unknown()).nullish()
        })),
        zPreviewWebSearchServerTool,
        zPreview20250311WebSearchServerTool,
        zLegacyWebSearchServerTool,
        zWebSearchServerTool,
        zFileSearchServerTool,
        zComputerUseServerTool,
        zCodeInterpreterServerTool,
        zMcpServerTool,
        zImageGenerationServerTool,
        zCodexLocalShellTool,
        zShellServerTool,
        zApplyPatchServerTool,
        zCustomTool,
        zNamespaceTool,
        zAdvisorServerToolOpenRouter,
        zSubagentServerToolOpenRouter,
        zDatetimeServerTool,
        zFilesServerTool,
        zFusionServerToolOpenRouter,
        zImageGenerationServerToolOpenRouter,
        zSearchModelsServerToolOpenRouter,
        zWebFetchServerTool,
        zWebSearchServerToolOpenRouter,
        zApplyPatchServerToolOpenRouter,
        zBashServerTool,
        zShellServerToolOpenRouter,
        zToolSearchServerTool,
        z.object({
            type: z.string()
        }),
        zMcpServerToolOpenRouter
    ])),
    type: z.enum(['additional_tools'])
});

/**
 * The tools a client-executed tool search loaded
 */
export const zToolSearchOutputItem = z.object({
    call_id: z.string(),
    execution: z.enum(['server', 'client']),
    id: z.string().nullish(),
    status: z.enum([
        'in_progress',
        'completed',
        'incomplete'
    ]).nullish(),
    tools: z.array(z.union([
        zFunctionTool.and(z.object({
            allowed_callers: z.array(z.enum(['direct', 'programmatic'])).nullish(),
            async: z.boolean().optional(),
            defer_loading: z.boolean().optional(),
            output_schema: z.record(z.string(), z.unknown()).nullish()
        })),
        zPreviewWebSearchServerTool,
        zPreview20250311WebSearchServerTool,
        zLegacyWebSearchServerTool,
        zWebSearchServerTool,
        zFileSearchServerTool,
        zComputerUseServerTool,
        zCodeInterpreterServerTool,
        zMcpServerTool,
        zImageGenerationServerTool,
        zCodexLocalShellTool,
        zShellServerTool,
        zApplyPatchServerTool,
        zCustomTool,
        zNamespaceTool,
        zAdvisorServerToolOpenRouter,
        zSubagentServerToolOpenRouter,
        zDatetimeServerTool,
        zFilesServerTool,
        zFusionServerToolOpenRouter,
        zImageGenerationServerToolOpenRouter,
        zSearchModelsServerToolOpenRouter,
        zWebFetchServerTool,
        zWebSearchServerToolOpenRouter,
        zApplyPatchServerToolOpenRouter,
        zBashServerTool,
        zShellServerToolOpenRouter,
        zToolSearchServerTool,
        z.object({
            type: z.string()
        }),
        zMcpServerToolOpenRouter
    ])),
    type: z.enum(['tool_search_output'])
});

/**
 * Input for a response request - can be a string or array of items
 */
export const zInputs = z.union([
    z.string(),
    z.array(z.union([
        zReasoningItem,
        zEasyInputMessage,
        zInputMessageItem,
        zFunctionCallItem,
        zFunctionCallOutputItem,
        zApplyPatchCallItem,
        zApplyPatchCallOutputItem,
        zOutputMessageItem.and(z.object({
            content: z.union([
                z.array(z.union([zResponseOutputText, zOpenAiResponsesRefusalContent])),
                z.string()
            ]).nullish(),
            type: z.enum(['message']).optional().default('message')
        })),
        zOutputReasoningItem.and(z.object({
            format: z.string().nullish(),
            summary: z.array(zReasoningSummaryText).nullish()
        })),
        zOutputWebSearchCallItem,
        zOutputFileSearchCallItem,
        zOutputImageGenerationCallItem,
        zOutputCodeInterpreterCallItem,
        zOutputComputerCallItem,
        zOutputDatetimeItem,
        zOutputWebSearchServerToolItem,
        zOutputCodeInterpreterServerToolItem,
        zOutputFileSearchServerToolItem,
        zOutputImageGenerationServerToolItem,
        zOutputBrowserUseServerToolItem,
        zOutputBashServerToolItem,
        zOutputTextEditorServerToolItem,
        zOutputApplyPatchServerToolItem,
        zOutputWebFetchServerToolItem,
        zOutputToolSearchServerToolItem,
        zOutputMemoryServerToolItem,
        zOutputArmorBlockedItem,
        zOutputSearchModelsServerToolItem,
        zOutputFusionServerToolItem,
        zOutputAdvisorServerToolItem,
        zOutputSubagentServerToolItem,
        zOutputFilesServerToolItem,
        zOutputShellServerToolItem,
        zLocalShellCallItem,
        zLocalShellCallOutputItem,
        zShellCallItem,
        zShellCallOutputItem,
        zMcpListToolsItem,
        zMcpApprovalRequestItem,
        zMcpApprovalResponseItem,
        zMcpCallItem,
        zCustomToolCallItem,
        zCustomToolCallOutputItem,
        zCompactionTriggerItem,
        zCompactionItem,
        zContextCompactionItem,
        zItemReferenceItem,
        zAdditionalToolsItem,
        zAgentMessageItem,
        zConfigurationUpdateItem,
        zToolSearchCallItem,
        zToolSearchOutputItem
    ]))
]);

/**
 * Request schema for Responses endpoint
 */
export const zResponsesRequest = z.object({
    access_programs: z.object({
        cyber: z.enum([
            'standard',
            'daybreak_blue',
            'daybreak_red'
        ]).optional()
    }).optional(),
    background: z.boolean().nullish(),
    cache_control: zAnthropicCacheControlDirective.optional(),
    context_management: z.array(zResponsesContextManagement).nullish(),
    debug: zChatDebugOptions.optional(),
    deferred_tools: zDeferredToolsControl.optional(),
    frequency_penalty: z.number().nullish(),
    image_config: zImageConfig.optional(),
    include: z.array(zResponseIncludesEnum).nullish(),
    input: zInputs.optional(),
    instructions: z.string().nullish(),
    max_output_tokens: z.int().nullish(),
    max_tool_calls: z.int().nullish(),
    metadata: zRequestMetadata.optional(),
    modalities: z.array(zOutputModalityEnum).optional(),
    model: z.string().optional(),
    models: z.array(z.string()).optional(),
    parallel_tool_calls: z.boolean().nullish(),
    plugins: z.array(z.union([
        zAutoRouterPlugin,
        zAutoBetaRouterPlugin,
        zModerationPlugin,
        zWebSearchPlugin,
        zWebFetchPlugin,
        zFileParserPlugin,
        zResponseHealingPlugin,
        zContextCompressionPlugin,
        zParetoRouterPlugin,
        zFusionPlugin,
        zSwitchyardRouterPlugin,
        zJevRouterPlugin,
        zAlignmentPlugin,
        zArmorPlugin
    ])).optional(),
    presence_penalty: z.number().nullish(),
    previous_response_id: z.unknown().optional(),
    prompt: zStoredPromptTemplate.optional(),
    prompt_cache_key: z.string().nullish(),
    prompt_cache_options: zPromptCacheOptions.optional(),
    provider: zProviderPreferences.optional(),
    reasoning: zReasoningConfig.optional(),
    route: zDeprecatedRoute.optional(),
    safety_identifier: z.string().nullish(),
    service_tier: z.enum([
        'auto',
        'default',
        'fast',
        'flex',
        'priority',
        'scale',
        'ultrafast'
    ]).nullish().default('auto'),
    session_id: z.string().max(256).optional(),
    stop: z.union([
        z.string(),
        z.array(z.string()).max(4)
    ]).nullish(),
    stop_server_tools_when: zStopServerToolsWhen.optional(),
    store: z.literal(false).optional().default(false),
    stream: z.boolean().optional().default(false),
    temperature: z.number().nullish(),
    text: zTextExtendedConfig.optional(),
    tool_choice: zOpenAiResponsesToolChoice.optional(),
    tools: z.array(z.union([
        zFunctionTool.and(z.object({
            allowed_callers: z.array(z.enum(['direct', 'programmatic'])).nullish(),
            async: z.boolean().optional(),
            defer_loading: z.boolean().optional(),
            output_schema: z.record(z.string(), z.unknown()).nullish()
        })),
        zPreviewWebSearchServerTool,
        zPreview20250311WebSearchServerTool,
        zLegacyWebSearchServerTool,
        zWebSearchServerTool,
        zFileSearchServerTool,
        zComputerUseServerTool,
        zCodeInterpreterServerTool,
        zMcpServerTool,
        zImageGenerationServerTool,
        zCodexLocalShellTool,
        zShellServerTool,
        zApplyPatchServerTool,
        zCustomTool,
        zNamespaceTool,
        zAdvisorServerToolOpenRouter,
        zSubagentServerToolOpenRouter,
        zDatetimeServerTool,
        zFilesServerTool,
        zFusionServerToolOpenRouter,
        zImageGenerationServerToolOpenRouter,
        zSearchModelsServerToolOpenRouter,
        zWebFetchServerTool,
        zWebSearchServerToolOpenRouter,
        zApplyPatchServerToolOpenRouter,
        zBashServerTool,
        zShellServerToolOpenRouter,
        zToolSearchServerTool,
        zMcpServerToolOpenRouter
    ])).optional(),
    top_k: z.int().optional(),
    top_logprobs: z.int().nullish(),
    top_p: z.number().nullish(),
    trace: zTraceConfig.optional(),
    truncation: zOpenAiResponsesTruncation.optional(),
    user: z.string().max(256).optional()
});

export const zSendChatCompletionRequestBody = zChatRequest;

export const zSendChatCompletionRequestHeaders = z.object({
    'X-OpenRouter-Metadata': zMetadataLevel.optional()
});

/**
 * Successful chat completion response
 */
export const zSendChatCompletionRequestResponse = zChatResult;

export const zCreateResponsesBody = zResponsesRequest;

export const zCreateResponsesHeaders = z.object({
    'X-OpenRouter-Metadata': zMetadataLevel.optional()
});

/**
 * Successful response
 */
export const zCreateResponsesResponse = zOpenResponsesResult;

export const zCreateMessagesBody = zMessagesRequest;

export const zCreateMessagesHeaders = z.object({
    'X-OpenRouter-Metadata': zMetadataLevel.optional()
});

/**
 * Successful response
 */
export const zCreateMessagesResponse = zMessagesResult;

/**
 * Embeddings request input
 */
export const zCreateEmbeddingsBody = z.object({
    dimensions: z.int().gte(1).optional(),
    encoding_format: z.enum(['float', 'base64']).optional(),
    input: z.union([
        z.string().min(1),
        z.array(z.string().min(1)),
        z.array(z.array(z.string().min(1)).min(1)).min(1),
        z.array(z.number()),
        z.array(z.array(z.number())),
        z.array(z.object({
            content: z.array(z.union([
                z.object({
                    text: z.string().min(1),
                    type: z.enum(['text'])
                }),
                z.object({
                    image_url: z.object({
                        url: z.string()
                    }),
                    type: z.enum(['image_url'])
                }),
                zContentPartInputAudio,
                zContentPartInputVideo,
                zContentPartInputFile
            ])).min(1)
        }))
    ]),
    input_type: z.string().optional(),
    model: z.string(),
    provider: zProviderPreferences.optional(),
    session_id: z.string().max(256).optional(),
    trace: zTraceConfig.optional(),
    user: z.string().optional()
});

/**
 * Embeddings response containing embedding vectors
 */
export const zCreateEmbeddingsResponse = z.object({
    data: z.array(z.object({
        document_index: z.int().optional(),
        embedding: z.union([
            z.array(z.number()),
            z.string()
        ]),
        index: z.int().optional(),
        object: z.enum(['embedding'])
    })),
    id: z.string().optional(),
    model: z.string(),
    object: z.enum(['list']),
    usage: z.object({
        cost: z.number().optional(),
        cost_details: zCostDetails.optional(),
        is_byok: z.boolean().optional(),
        prompt_tokens: z.int(),
        prompt_tokens_details: z.object({
            audio_tokens: z.int().optional(),
            file_tokens: z.int().optional(),
            image_tokens: z.int().optional(),
            text_tokens: z.int().optional(),
            video_tokens: z.int().optional()
        }).optional(),
        total_tokens: z.int()
    }).optional()
});

export const zListEmbeddingsModelsQuery = z.object({
    offset: z.int().gte(0).nullish().default(0),
    limit: z.int().gte(1).lte(1000).optional().default(500)
});

/**
 * Returns a list of embeddings models
 */
export const zListEmbeddingsModelsResponse = zEmbeddingsModelsListResponse;

/**
 * Rerank request input
 */
export const zCreateRerankBody = z.object({
    documents: z.array(z.union([z.string(), z.object({
            image: z.string().optional(),
            text: z.string().optional()
        })])).min(1),
    model: z.string(),
    provider: zProviderPreferences.optional(),
    query: z.string(),
    session_id: z.string().max(256).optional(),
    top_n: z.int().gte(1).optional(),
    trace: zTraceConfig.optional(),
    user: z.string().max(256).optional()
});

/**
 * Rerank response containing ranked results
 */
export const zCreateRerankResponse = z.object({
    id: z.string().optional(),
    model: z.string(),
    provider: z.string().optional(),
    results: z.array(z.object({
        document: z.object({
            image: z.string().optional(),
            text: z.string().optional()
        }),
        index: z.int(),
        relevance_score: z.number()
    })),
    usage: z.object({
        cost: z.number().optional(),
        search_units: z.int().optional(),
        total_tokens: z.int().optional()
    }).optional()
});

export const zListRerankModelsQuery = z.object({
    offset: z.int().gte(0).nullish().default(0),
    limit: z.int().gte(1).lte(1000).optional().default(500)
});

/**
 * Returns a list of rerank models
 */
export const zListRerankModelsResponse = zRerankModelsListResponse;

export const zCreateSystemoneBody = zDecisionsRequest;

/**
 * Decisions response
 */
export const zCreateSystemoneResponse = zDecisionsResponse;

export const zCreateApiAlphaDecisionsBody = zDecisionsRequest;

/**
 * Decisions response
 */
export const zCreateApiAlphaDecisionsResponse = zDecisionsResponse;

export const zCreateApiAlphaExtractionsBody = zExtractionsRequest;

/**
 * Extractions response
 */
export const zCreateApiAlphaExtractionsResponse = zExtractionsResponse;

export const zGetModelsQuery = z.object({
    offset: z.int().gte(0).nullish().default(0),
    limit: z.int().gte(1).lte(1000).optional().default(500),
    category: z.enum([
        'programming',
        'roleplay',
        'marketing',
        'marketing/seo',
        'technology',
        'science',
        'translation',
        'legal',
        'finance',
        'health',
        'trivia',
        'academia'
    ]).optional(),
    supported_parameters: z.string().optional(),
    output_modalities: z.string().optional(),
    sort: z.enum([
        'most-popular',
        'newest',
        'top-weekly',
        'pricing-low-to-high',
        'pricing-high-to-low',
        'context-high-to-low',
        'throughput-high-to-low',
        'latency-low-to-high',
        'intelligence-high-to-low',
        'coding-high-to-low',
        'agentic-high-to-low',
        'finance-and-accounting-high-to-low',
        'strategy-and-ops-high-to-low',
        'legal-high-to-low',
        'healthcare-and-medical-high-to-low',
        'engineering-high-to-low',
        'economics-high-to-low',
        'cyber-high-to-low',
        'openness-high-to-low',
        'multilingual-high-to-low',
        'decision-high-to-low',
        'design-arena-elo-high-to-low'
    ]).optional(),
    q: z.string().optional(),
    input_modalities: z.string().optional(),
    endpoints: z.string().optional(),
    context: z.int().gte(1).optional(),
    min_price: z.number().gte(0).nullish(),
    max_price: z.number().gte(0).nullish(),
    arch: z.string().optional(),
    model_authors: z.string().optional(),
    providers: z.string().optional(),
    distillable: z.enum(['true', 'false']).optional(),
    zdr: z.enum(['true']).optional(),
    region: z.enum(['eu', 'us']).optional(),
    min_output_price: z.number().gte(0).nullish(),
    max_output_price: z.number().gte(0).nullish(),
    min_age_days: z.int().gte(0).nullish(),
    max_age_days: z.int().gte(0).nullish(),
    min_intelligence_index: z.number().gte(0).nullish(),
    max_intelligence_index: z.number().gte(0).nullish(),
    min_coding_index: z.number().gte(0).nullish(),
    max_coding_index: z.number().gte(0).nullish(),
    min_agentic_index: z.number().gte(0).nullish(),
    max_agentic_index: z.number().gte(0).nullish(),
    min_finance_and_accounting_index: z.number().gte(0).nullish(),
    max_finance_and_accounting_index: z.number().gte(0).nullish(),
    min_strategy_and_ops_index: z.number().gte(0).nullish(),
    max_strategy_and_ops_index: z.number().gte(0).nullish(),
    min_legal_index: z.number().gte(0).nullish(),
    max_legal_index: z.number().gte(0).nullish(),
    min_healthcare_and_medical_index: z.number().gte(0).nullish(),
    max_healthcare_and_medical_index: z.number().gte(0).nullish(),
    min_engineering_index: z.number().gte(0).nullish(),
    max_engineering_index: z.number().gte(0).nullish(),
    min_economics_index: z.number().gte(0).nullish(),
    max_economics_index: z.number().gte(0).nullish(),
    min_cyber_index: z.number().gte(0).nullish(),
    max_cyber_index: z.number().gte(0).nullish(),
    min_openness_index: z.number().gte(0).nullish(),
    max_openness_index: z.number().gte(0).nullish(),
    min_multilingual_index: z.number().gte(0).nullish(),
    max_multilingual_index: z.number().gte(0).nullish(),
    min_decision_index: z.number().gte(0).nullish(),
    max_decision_index: z.number().gte(0).nullish(),
    min_tool_success_rate: z.number().gte(0).lte(1).nullish(),
    max_tool_success_rate: z.number().gte(0).lte(1).nullish()
});

/**
 * Returns a list of models or RSS feed
 */
export const zGetModelsResponse = zModelsListResponse;

export const zListModelsUserQuery = z.object({
    offset: z.int().gte(0).nullish().default(0),
    limit: z.int().gte(1).lte(1000).optional().default(500),
    output_modalities: z.string().optional(),
    sort: z.enum([
        'most-popular',
        'newest',
        'top-weekly',
        'pricing-low-to-high',
        'pricing-high-to-low',
        'context-high-to-low',
        'throughput-high-to-low',
        'latency-low-to-high',
        'intelligence-high-to-low',
        'coding-high-to-low',
        'agentic-high-to-low',
        'finance-and-accounting-high-to-low',
        'strategy-and-ops-high-to-low',
        'legal-high-to-low',
        'healthcare-and-medical-high-to-low',
        'engineering-high-to-low',
        'economics-high-to-low',
        'cyber-high-to-low',
        'openness-high-to-low',
        'multilingual-high-to-low',
        'decision-high-to-low',
        'design-arena-elo-high-to-low'
    ]).optional(),
    client: z.enum([
        'claude_code',
        'claude_desktop',
        'codex'
    ]).optional()
});

/**
 * Returns a list of models filtered by user provider preferences
 */
export const zListModelsUserResponse = zModelsListResponse;

export const zGetModelPath = z.object({
    author: z.string(),
    slug: z.string()
});

/**
 * Returns the model details
 */
export const zGetModelResponse = zModelResponse;

export const zListEndpointsPath = z.object({
    author: z.string(),
    slug: z.string()
});

/**
 * Returns a list of endpoints
 */
export const zListEndpointsResponse2 = z.object({
    data: zListEndpointsResponse
});

export const zGetGenerationQuery = z.object({
    id: z.string().max(128).regex(/^gen-[0-9A-Za-z-]+$/)
});

/**
 * Returns the request metadata for this generation
 */
export const zGetGenerationResponse = zGenerationResponse;

export const zListGenerationContentQuery = z.object({
    id: z.string().max(128).regex(/^gen-[0-9A-Za-z-]+$/)
});

/**
 * Returns the stored prompt and completion content, plus the failure error when the generation failed
 */
export const zListGenerationContentResponse = zGenerationContentResponse;

export const zCreateImagesBody = zImageGenerationRequest;

/**
 * Image generation response
 */
export const zCreateImagesResponse = zImageGenerationResponse;

export const zCreateImagesJobsBody = zImageGenerationRequest;

/**
 * Image generation job accepted
 */
export const zCreateImagesJobsResponse = zImageGenerationJobResponse;

export const zListImagesJobsPath = z.object({
    jobId: z.string().min(1)
});

/**
 * Image generation job status
 */
export const zListImagesJobsResponse = zImageGenerationJobResponse;

/**
 * List of image generation models
 */
export const zListImageModelsResponse = zImageModelsListResponse;

export const zCreateVideosBody = zVideoGenerationRequest;

/**
 * Video generation request accepted
 */
export const zCreateVideosResponse = zVideoGenerationResponse;

export const zGetVideosPath = z.object({
    jobId: z.string().min(1)
});

/**
 * Video generation status
 */
export const zGetVideosResponse = zVideoGenerationResponse;

export const zListVideosContentPath = z.object({
    jobId: z.string().min(1)
});

export const zListVideosContentQuery = z.object({
    index: z.int().gte(0).nullish().default(0)
});

/**
 * Video content stream. The body is the raw video bytes proxied from the upstream provider, and the Content-Type reflects the provider media type (video/mp4).
 */
export const zListVideosContentResponse = z.string();

/**
 * Returns a list of video generation models
 */
export const zListVideosModelsResponse = zVideoModelsListResponse;

export const zCreateAudioSpeechBody = zSpeechRequest;

/**
 * Raw audio bytestream. Content-Type varies by requested format (audio/mpeg for mp3, audio/pcm for pcm — 16-bit little-endian).
 */
export const zCreateAudioSpeechResponse = z.string();

/**
 * List of text-to-speech models
 */
export const zListSpeechModelsResponse = zSpeechModelsListResponse;

export const zCreateAudioTranscriptionsBody = zSttRequest;

/**
 * Transcription result
 */
export const zCreateAudioTranscriptionsResponse = zSttResponse;

/**
 * List of speech-to-text models
 */
export const zListTranscriptionModelsResponse = zTranscriptionModelsListResponse;
