import { useSyncExternalStore } from "react";
import {
  hasAssessmentRetries,
  hasAssessmentRetryProblem,
  hasNonRecoverableAssessmentRetries,
  SHUTDOWN_MESSAGE,
  subscribeToAssessmentRetries,
} from "../api/assessmentRetry";

export default function AssessmentShutdownNotice() {
  const retrying = useSyncExternalStore(
    subscribeToAssessmentRetries,
    hasAssessmentRetries,
    () => false,
  );
  const cannotRestore = useSyncExternalStore(
    subscribeToAssessmentRetries,
    hasNonRecoverableAssessmentRetries,
    () => false,
  );
  const problem = useSyncExternalStore(
    subscribeToAssessmentRetries,
    hasAssessmentRetryProblem,
    () => false,
  );
  if (!retrying && !problem) return null;
  return (
    <div className="alert" role="status">
      {retrying && SHUTDOWN_MESSAGE}
      {retrying &&
        cannotRestore &&
        " Keep this page open for automatic retry. After a reload, re-enter credentials if prompted; other submissions may need to be started again."}
      {problem &&
        " A saved assessment action could not be retried or stored. Open the assessment to check its status."}
    </div>
  );
}
