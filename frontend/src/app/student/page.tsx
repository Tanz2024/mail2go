import StudentHome from "@/app/demo/student/page";
import { ApiProvider } from "@/components/auth/api-provider";

export default function StudentRoute() {
  return <ApiProvider role="student"><StudentHome /></ApiProvider>;
}
