import { defaultMessageFor, ERROR_CODES, type ErrorCode } from '#shared/errors.ts'

export class ApiProblem extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly detail?: string
  readonly headers?: Record<string, string>

  constructor(
    code: ErrorCode,
    options: { message?: string; detail?: string; headers?: Record<string, string> } = {},
  ) {
    super(options.message ?? defaultMessageFor(code, options.detail))
    this.name = 'ApiProblem'
    this.code = code
    this.status = ERROR_CODES[code]
    this.detail = options.detail
    this.headers = options.headers
  }
}
