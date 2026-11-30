import { AwsStorageService } from '@/services/awsStorageService';
import { startBrowserDownload } from '@/utils/browserDownload';

/**
 * Download a pipeline project's whole data file, the JSONL the replay reads.
 *
 * Asks for a fresh link every time rather than reusing the replay's: a link
 * lasts 15 minutes, and storage checks it when the download starts, not
 * while it runs, so a fresh one gives the browser the longest window to
 * start, or to resume after a dropped connection.
 *
 * Rejects when the project has no data file, or when storage could not be
 * asked; nothing is downloaded then.
 */
export async function downloadPipelineData(outputVideoId: string): Promise<void> {
  const source = await AwsStorageService.getPipelineDataSource(outputVideoId);
  if (!source) {
    throw new Error('This match has no pipeline data to export.');
  }
  startBrowserDownload(source.url);
}
