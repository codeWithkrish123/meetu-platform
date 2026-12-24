import { MeetingRoomClient } from "../../../components/meeting/MeetingRoomClient.tsx";

export default async function MeetingRoomPage({
  params,
}: {
  params: Promise<{ roomId: string }>;
}) {
  const { roomId } = await params;
  return <MeetingRoomClient roomId={roomId} />;
}
