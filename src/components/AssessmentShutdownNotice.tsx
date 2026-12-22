import { useSyncExternalStore } from "react";
import {
  hasAssessmentRetries,
  SHUTDOWN_MESSAGE,
  subscribeToAssessmentRetries,
} from "../api/assessmentRetry";

export default function AssessmentShutdownNotice() {
  const retrying = useSyncExternalStore(
    subscribeToAssessmentRetries,
    hasAssessmentRetries,
    () => false,
  );
  return retrying ? (
    <div className="alert" role="status">
      {SHUTDOWN_MESSAGE}
    </div>
  ) : null;
}
