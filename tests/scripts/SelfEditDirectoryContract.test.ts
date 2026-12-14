import { expect,test } from "bun:test";
import { parseManagedDirectories } from "../../scripts/selfedit/ManagedOwner";
const hex=(text:string)=>Buffer.from(text).toString("hex");
const valid=["DIRECTORIES",hex("C:\\task\\source"),hex("C:\\task\\deployment"),"1".repeat(48),"2".repeat(48),`deployment:${"2".repeat(48)}`];
test("directory frame preserves the complete native volume and file identity",()=>{
  expect(parseManagedDirectories(valid.join(" "))).toEqual({sourceRoot:"C:\\task\\source",deploymentRoot:"C:\\task\\deployment",sourceDirectoryFileId:valid[3]!,deploymentDirectoryFileId:valid[4]!,deploymentId:valid[5]!});
});
test.each([
  ["generation_file_packet",0,"ROOTS"],
  ["volume_mismatch",5,`deployment:${"3".repeat(16)}${"2".repeat(32)}`],
  ["truncated_file_id",4,"2".repeat(47)],
  ["uppercase_file_id",4,"A".repeat(48)],
  ["relative_path",1,hex("task/source")],
  ["parent_escape",2,hex("C:\\task\\..\\outside")],
  ["invalid_utf8",1,"ff"],
  ["nul_path",1,hex("C:\\task\0source")],
]as const)("directory frame refuses %s",(_name,index,value)=>{const changed=[...valid];changed[index]=value;expect(()=>parseManagedDirectories(changed.join(" "))).toThrow("managed_owner_directories_unknown");});
