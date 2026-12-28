import { ERROR_CODES, type ErrorCode } from '#shared/errors.ts'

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

function defaultMessageFor(code: ErrorCode, detail?: string): string {
  switch (code) {
    case 'signInRequired': return 'Please sign in to continue.'
    case 'invalidCredentials': return 'Invalid username or password.'
    case 'tokenInvalid': return 'The access token is not valid.'
    case 'tokenExpired': return 'The access token has expired.'
    case 'sharePasswordRequired': return 'This share link requires a password.'
    case 'sharePasswordInvalid': return 'Incorrect share link password.'
    case 'forbidden': return detail ?? 'You do not have permission to perform this action.'
    case 'badOrigin': return detail ?? 'Request origin is not allowed.'
    case 'missingCapability': return detail ?? 'You lack the required capability for this action.'
    case 'missingPermission': return detail ? `Access token is missing the ${detail} scope.` : 'Access token lacks permission.'
    case 'sessionRequired': return 'This action requires an interactive browser session.'
    case 'notFound': return detail ?? 'Resource not found.'
    case 'personNotFound': return 'User account not found.'
    case 'spaceNotFound': return 'Space not found.'
    case 'documentNotFound': return 'Document not found.'
    case 'versionNotFound': return 'Document version not found.'
    case 'shareNotFound': return 'Share link not found or expired.'
    case 'attachmentNotFound': return 'Attachment not found.'
    case 'moveConfirmationRequired': return 'Moving this document can give more people access to it, its subpages and their attachments.'
    case 'notificationNotFound': return 'Notification not found.'
    case 'pushSubscriptionNotFound': return 'Desktop push subscription not found for this browser.'
    case 'conflict': return detail ?? 'Operation conflicts with existing state.'
    case 'duplicateName': return detail ?? 'An item with this name already exists.'
    case 'groupInUse': return detail ?? 'Remove this group\'s role bindings before deleting it.'
    case 'tooManyPushSubscriptions': return 'This account has reached the maximum number of subscribed browsers.'
    case 'invalidInput': return detail ?? 'Invalid request parameters.'
    case 'invalidPushEndpoint': return 'Unsupported or invalid browser push endpoint.'
    case 'cycleDetected': return detail ?? 'Cannot move an item inside itself or its descendants.'
    case 'payloadTooLarge': return 'Request payload exceeds the allowed size limit.'
    case 'unsupportedMediaType': return detail ?? 'Unsupported file or content type.'
    case 'tooManySignInAttempts': return 'Too many failed sign-in attempts. Please try again later.'
    case 'signupLinkInvalid': return 'This sign-up link is invalid or has expired. Request a new link to continue.'
    case 'tooManySignupAttempts': return 'Too many sign-up requests. Please try again later.'
    case 'tooManyPushTests': return 'Too many test notifications sent recently. Please wait a minute and try again.'
    case 'internal': return 'Something went wrong.'
    case 'searchUnavailable': return 'Search service is currently unavailable.'
    case 'pushDisabled': return 'Desktop push notifications are disabled on this server.'
  }
}
