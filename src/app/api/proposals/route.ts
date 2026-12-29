import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/server/db";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const origin=request.headers.get("origin");
  const expectedOrigin=new URL(process.env.BETTER_AUTH_URL??request.url).origin;
  if(!origin||origin!==expectedOrigin)return NextResponse.json({error:"Request origin is not allowed."},{status:403});
  const session=await auth.api.getSession({headers:request.headers});
  if(!session?.user?.id)return NextResponse.json({error:"Sign in to submit a proposal."},{status:401});
  const user=await prisma.user.findUnique({where:{id:session.user.id},select:{status:true,creatorProfile:{select:{id:true,acceptingWork:true}}}});
  if(!user||user.status!=="ACTIVE"||!user.creatorProfile)return NextResponse.json({error:"An active creator profile is required."},{status:403});
  if(!user.creatorProfile.acceptingWork)return NextResponse.json({error:"Your profile is not currently accepting work."},{status:403});
  let body:unknown;try{body=await request.json();}catch{return NextResponse.json({error:"Invalid request body."},{status:400});}
  if(!body||typeof body!=="object")return NextResponse.json({error:"Invalid proposal details."},{status:400});
  const input=body as Record<string,unknown>,briefId=typeof input.briefId==="string"?input.briefId.trim():"",coverMessage=typeof input.coverMessage==="string"?input.coverMessage.trim():"",amount=Number(input.amount),estimatedDays=input.estimatedDays===""||input.estimatedDays==null?null:Number(input.estimatedDays);
  if(!briefId||coverMessage.length<30||coverMessage.length>3000||!Number.isSafeInteger(amount)||amount<=0||(estimatedDays!==null&&(!Number.isInteger(estimatedDays)||estimatedDays<1||estimatedDays>365)))return NextResponse.json({error:"Provide a proposal of 30–3,000 characters, a positive whole-number fee and a valid delivery estimate."},{status:400});
  const brief=await prisma.brief.findUnique({where:{id:briefId},select:{id:true,clientId:true,status:true}});
  if(!brief||brief.status!=="OPEN")return NextResponse.json({error:"This project is no longer open for proposals."},{status:404});
  if(brief.clientId===session.user.id)return NextResponse.json({error:"You cannot submit a proposal to your own project."},{status:403});
  try{const proposal=await prisma.proposal.create({data:{briefId,creatorId:user.creatorProfile.id,creatorUserId:session.user.id,coverMessage,amount,currency:"MWK",estimatedDays,status:"SUBMITTED",applicationFeeRequired:false},select:{id:true,status:true,createdAt:true}});return NextResponse.json({data:proposal},{status:201});}
  catch(error){if(error&&typeof error==="object"&&"code"in error&&error.code==="P2002")return NextResponse.json({error:"You have already submitted a proposal for this project."},{status:409});return NextResponse.json({error:"We could not submit your proposal. Please try again."},{status:500});}
}
