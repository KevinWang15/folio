export const ERROR_CODES = {
  signInRequired: 401,
  invalidCredentials: 401,
  tokenInvalid: 401,
  tokenExpired: 401,
  sharePasswordRequired: 401,
  sharePasswordInvalid: 401,
  forbidden: 403,
  badOrigin: 403,
  missingCapability: 403,
  missingPermission: 403,
  sessionRequired: 403,
  tokenRequired: 403,
  notFound: 404,
  personNotFound: 404,
  spaceNotFound: 404,
  documentNotFound: 404,
  versionNotFound: 404,
  shareNotFound: 404,
  attachmentNotFound: 404,
  notificationNotFound: 404,
  pushSubscriptionNotFound: 404,
  conflict: 409,
  moveConfirmationRequired: 409,
  duplicateName: 409,
  groupInUse: 409,
  tooManyPushSubscriptions: 409,
  invalidInput: 400,
  invalidPushEndpoint: 400,
  cycleDetected: 400,
  payloadTooLarge: 413,
  unsupportedMediaType: 415,
  tooManySignInAttempts: 429,
  signupLinkInvalid: 400,
  tooManySignupAttempts: 429,
  tooManyPushTests: 429,
  internal: 500,
  searchUnavailable: 503,
  pushDisabled: 503,
} as const

export type ErrorCode = keyof typeof ERROR_CODES

export interface ErrorAnswer {
  code: ErrorCode
  error: string
  detail?: string
}

export function defaultMessageFor(code: ErrorCode, detail?: string): string {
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
    case 'tokenRequired': return 'Send a personal access token in the Authorization header to sign in with it.'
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
