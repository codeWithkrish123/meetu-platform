import { PreJoinClient } from "../../../../components/meeting/PreJoinClient.tsx";

export default async function JoinMeetingPage({
  params,
}: {
  params: Promise<{ roomId: string }>;
}) {
  const { roomId } = await params;
  return <PreJoinClient roomId={roomId} />;
}
