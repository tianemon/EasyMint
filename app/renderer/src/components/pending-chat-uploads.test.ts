import { expect,it,vi } from "vitest";
import { preparePickerFile, materializePickerFiles,hasPickerFiles } from "./pending-chat-uploads";
it("writes nothing for picker drafts and coalesces concurrent sends of the same file",async()=>{
  const read=vi.fn(()=>new Blob([new Uint8Array([1,2])]).stream());
  const file={name:"sample.txt",stream:read} as unknown as File;
  const a=await preparePickerFile(file,"doc"),cancelled=await preparePickerFile(file,"doc");
  expect(a.path).not.toEqual(cancelled.path); expect(read).toHaveBeenCalledTimes(2);
  read.mockImplementation(()=>{throw new Error("original file has moved");});
  const save=vi.fn(async()=>({path:"/uploads/protected-copy.txt",dataUrl:""}));
  const [one,two]=await Promise.all([materializePickerFiles([a],save),materializePickerFiles([a],save)]);
  expect(read).toHaveBeenCalledTimes(2); expect(save).toHaveBeenCalledOnce();expect(one).toEqual(two);
  expect(one[0]).toMatchObject({path:"/uploads/protected-copy.txt",name:"sample.txt"});expect(hasPickerFiles(one)).toBe(false);
  expect(await materializePickerFiles(one,save)).toEqual(one);expect(save).toHaveBeenCalledOnce();
});
it("keeps an unsent selection available after an unsuccessful materialization",async()=>{
  const file=new File([new Uint8Array(3)],"source.md");
  const selected=await preparePickerFile(file,"doc");
  const save=vi.fn().mockRejectedValueOnce(new Error("IO")).mockResolvedValue({path:"ready",dataUrl:""});
  await expect(materializePickerFiles([selected],save)).rejects.toThrow("IO");
  expect((await materializePickerFiles([selected],save))[0]?.path).toEqual("ready");
});
