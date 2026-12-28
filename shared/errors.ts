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
