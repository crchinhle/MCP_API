import type { CitationDetailDto } from '../../infrastructure/api/generated';
import { FileTextOutlined } from '@ant-design/icons';
import { Button } from 'antd';

export function KnowledgeCitations({
  citations = [],
}: {
  citations?: readonly CitationDetailDto[];
}) {
  if (!citations.length) return null;
  return (
    <section aria-label="Nguồn tham khảo" className="knowledge-citations">
      {citations
        .filter(
          (citation, index) =>
            citations.findIndex(
              (item) => item.documentId === citation.documentId,
            ) === index,
        )
        .map((citation) => (
          <div key={citation.documentId}>
            <Button icon={<FileTextOutlined aria-hidden="true" />} href={`/help/${encodeURIComponent(citation.documentId)}`}>
              Xem nguồn: {citation.documentTitle}
            </Button>
            <details>
              <summary>Trích dẫn · phiên bản {citation.documentVersion}</summary>
              <p>{citation.excerpt}</p>
            </details>
          </div>
        ))}
    </section>
  );
}
