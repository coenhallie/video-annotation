// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startBrowserDownload } from '@/utils/browserDownload';

const URL = 'https://bucket.s3.eu-west-2.amazonaws.com/pipeline-output/abc/data_hose.jsonl?X-Amz-Signature=1';

describe('startBrowserDownload', () => {
  afterEach(() => vi.restoreAllMocks());

  it('follows a link to the URL, in the page while it does, and leaves nothing behind', () => {
    const clicked: Array<{ href: string; connected: boolean }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      // Firefox follows a clicked link only while it is in the document.
      clicked.push({ href: this.href, connected: this.isConnected });
    });

    startBrowserDownload(URL);

    expect(clicked).toEqual([{ href: URL, connected: true }]);
    expect(document.querySelectorAll('a')).toHaveLength(0);
  });
});
