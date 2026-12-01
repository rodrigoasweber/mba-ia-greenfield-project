import { attachmentDisposition } from './content-disposition.util';

describe('attachmentDisposition', () => {
  it('should quote a plain ASCII file name', () => {
    expect(attachmentDisposition('aula.mp4')).toBe(
      `attachment; filename="aula.mp4"; filename*=UTF-8''aula.mp4`,
    );
  });

  it('should neutralize quotes and backslashes in the quoted fallback', () => {
    expect(attachmentDisposition('a"b\\c.mp4')).toContain(
      'filename="a_b_c.mp4"',
    );
  });

  it('should keep non-ASCII names in the UTF-8 extended parameter', () => {
    const header = attachmentDisposition('aula ção.mp4');

    expect(header).toContain('filename="aula __o.mp4"');
    expect(header).toContain(`filename*=UTF-8''aula%20%C3%A7%C3%A3o.mp4`);
  });
});
