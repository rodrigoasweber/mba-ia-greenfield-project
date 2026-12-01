import { DomainException } from '../common/exceptions/domain.exception';

export class ChannelNotFoundException extends DomainException {
  constructor() {
    super('CHANNEL_NOT_FOUND', 404, 'The authenticated user has no channel');
  }
}

/** Also raised for videos owned by someone else — existence is not revealed. */
export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class InvalidUploadStateException extends DomainException {
  constructor() {
    super(
      'INVALID_UPLOAD_STATE',
      409,
      'The video is not waiting for an upload',
    );
  }
}

export class InvalidPartNumberException extends DomainException {
  constructor(partCount: number) {
    super(
      'VALIDATION_ERROR',
      400,
      `partNumbers must be between 1 and ${partCount}`,
    );
  }
}
