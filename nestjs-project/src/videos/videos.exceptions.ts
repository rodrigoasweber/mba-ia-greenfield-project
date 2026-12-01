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

export class InvalidUploadPartsException extends DomainException {
  constructor(reason: string) {
    super(
      'INVALID_UPLOAD_PARTS',
      400,
      `Storage rejected the uploaded parts (${reason})`,
    );
  }
}

export class UploadSizeMismatchException extends DomainException {
  constructor() {
    super(
      'UPLOAD_SIZE_MISMATCH',
      422,
      'The uploaded file size does not match the declared size',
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

export class VideoNotReadyException extends DomainException {
  constructor() {
    super('VIDEO_NOT_READY', 409, 'The video has not finished processing');
  }
}
