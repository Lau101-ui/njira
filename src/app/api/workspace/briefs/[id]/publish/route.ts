import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";

export async function POST(request: Request,{params}:{params:Promise<{id:string}>}) {
  const origin=request.headers.get("origin"),expectedOrigin=new URL(process.env.BETTER_AUTH_URL??request.url).origin;
  if(!origin||origin!==expectedOrigin)return NextResponse.json({error:"Request origin is not allowed."},{status:403});
  const session=await auth.api.getSession({headers:request.headers});
  if(!session?.user?.id)return NextResponse.json({error:"Sign in to publish this brief."},{status:401});
  const user=await prisma.user.findUnique({where:{id:session.user.id},select:{status:true,clientProfile:{select:{id:true}}}});
  if(!user||user.status!=="ACTIVE"||!user.clientProfile)return NextResponse.json({error:"An active client profile is required."},{status:403});
  const {id}=await params;
  const brief=await prisma.brief.findFirst({where:{id,clientId:session.user.id},select:{id:true,status:true,title:true,description:true}});
  if(!brief)return NextResponse.json({error:"Brief not found."},{status:404});
  if(brief.status!=="DRAFT")return NextResponse.json({error:"Only private drafts can be published."},{status:409});
  if(brief.title.trim().length<5||brief.description.trim().length<40)return NextResponse.json({error:"Complete the brief before publishing it."},{status:400});
  const updated=await prisma.brief.updateMany({where:{id,clientId:session.user.id,status:"DRAFT"},data:{status:"OPEN"}});
  if(updated.count!==1)return NextResponse.json({error:"This brief changed before it could be published. Refresh and try again."},{status:409});
  return NextResponse.json({data:{id,status:"OPEN"}});
}
