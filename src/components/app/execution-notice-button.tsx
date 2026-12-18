"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import { orderApi } from "@/lib/api/endpoints";

export function ExecutionNoticeButton({ orderRef }: { orderRef: string }) {
  const [downloading, setDownloading] = useState(false);

  async function download() {
    setDownloading(true);
    try {
      const { blob, filename } = await orderApi.executionNotice(orderRef);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        // Let the browser start the download before releasing the blob.
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) {
      toast.error("Could not download the execution notice", {
        description: errorMessage(error),
      });
    } finally {
      setDownloading(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={downloading}
      aria-busy={downloading}
      onClick={download}
    >
      <Download aria-hidden />
      {downloading ? "Generating PDF…" : "Download execution notice (PDF)"}
    </Button>
  );
}
